// The chat loop: one agent, a short tool loop, two pauses that only Marta can resolve.
//   model proposes tool calls → schema check → policy:
//     irreversible → scopes present? else consent pause → confirmation pause (text built by code)
//     otherwise    → act; a Company challenge (401/403 with scope) becomes a consent pause
//   → redacted, labelled result back to the model → until an answer or a budget runs out.
// Fail closed: an engine error or timeout stops the turn before any further action.
// No loops: per turn (Marta's message up to the final line, across her answers to the cards) the
// code caps model calls, tool attempts (invalid ones and pauses included), consecutive errors,
// repeated identical actions and agent time; scopes Marta refused are not asked again until her
// next message. Every stop carries a reason.
import { randomBytes } from "node:crypto";
import { type AgentBrain, type BrandProfile, type ChatMessage, type ToolCall, type ToolResult, type Usage, BrainError } from "./brain.ts";
import { asCompanyData } from "./redact.ts";
import { cardShown, type Card } from "./cards.ts";
import { highlighter, type AssistantTextConfig, type Flagged, type Span } from "./assistant-text.ts";
import { TOOLS, profileBlock, systemPrompt, toolByName, toolSpecs } from "./tools.ts";

export type ToolOutcome = { kind: "ok"; data: unknown; source: string; card?: Card } | { kind: "error"; message: string } | { kind: "consent"; scopes: string[]; reason: string };

// Everything the loop needs from the Personal Agent; the real one speaks Poppy, tests use a fake.
export interface ToolRuntime {
    profile(): BrandProfile;
    grantedScopes(): string[];
    execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
    // Marta signs in on the Company's page and approves these scopes (she may approve fewer).
    signIn(scopes: string[]): Promise<{ granted: string[] }>;
    // What Marta is asked to confirm, written by code from validated arguments and Company data.
    describeIrreversible(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }>;
}

export type ChatLimits = {
    maxModelCalls: number;
    maxToolCalls: number;
    maxConsecutiveErrors: number;
    modelTimeoutMs: number;
    toolTimeoutMs: number;
    turnTimeoutMs: number;
    // Weighted by cost: a token read from the prompt cache costs far less than one sent anew.
    sessionTokenBudget: number;
    tokenWeights: TokenWeights;
    historyMessages: number;
    maxResultChars: number;
    // "all": the first sign-in asks every account scope the tools use, so Marta signs in once and
    // unticks what she doesn't want; "needed": only what the action requires (least privilege).
    signInScopes?: "all" | "needed";
    lightScopes?: string[];
};

export type TokenWeights = { input: number; cacheWrite: number; cacheRead: number; output: number };

// What a model call costs against the session budget: uncached input, cache writes and reads, output.
export function weightedTokens(u: Usage, w: TokenWeights): number {
    const uncached = Math.max(0, u.inputTokens - u.cacheReadTokens - u.cacheWriteTokens);
    return uncached * w.input + u.cacheWriteTokens * w.cacheWrite + u.cacheReadTokens * w.cacheRead + u.outputTokens * w.output;
}

export type StopReason = "max_model_calls" | "max_tool_calls" | "consecutive_errors" | "repeated_action" | "turn_timeout" | "token_budget" | "model_error";
export type Stop = { reason: StopReason; message: string };

// `scopes`: what the sign-in asks (Marta may untick some); `needed`: what this action requires.
export type ConsentPause = { id: string; kind: "consent"; scopes: string[]; needed: string[]; reason: string; tool: string; signedIn?: boolean };
export type ConfirmPause = { id: string; kind: "confirm"; summary: string; tool: string };
export type Pause = ConsentPause | ConfirmPause;
export type Step = { tool: string; outcome: "ok" | "error" | "consent" | "confirm" | "declined" | "invalid" | "repeated" | "skipped"; detail?: string };
// `stopped`: a limit ended the turn; `error` (with stopReason model_error): the engine failed.
// `flagged`: the highlighter matched text written for AI assistants in the shop's data of this reply.
export type TurnResult = { reply?: string; pause?: Pause; cards?: Card[]; flagged?: Flagged; steps: Step[]; error?: string; stopped?: Stop; stopReason?: StopReason; usage: Usage; brain: AgentBrain["id"]; durationMs: number };

type Pending = { pause: Pause; call: ToolCall; done: ToolResult[]; rest: ToolCall[] };

const id = (p: string) => `${p}_${randomBytes(6).toString("base64url")}`;

// A card answered after the chat moved on: a new message or "Restart" closed it. Nothing is done.
export const STALE_PAUSE = "This request is no longer active: another message arrived in the meantime or the chat was restarted. No action was carried out: repeat the request.";

class StopSignal extends Error {
    readonly stop: Stop;
    constructor(stop: Stop) {
        super(stop.message);
        this.stop = stop;
    }
}

const STOP_TEXT: Record<StopReason, string> = {
    max_model_calls: "too many reasoning steps for one message",
    max_tool_calls: "too many actions for one message",
    consecutive_errors: "too many errors in a row",
    repeated_action: "it was repeating the same action",
    turn_timeout: "message time limit exceeded",
    token_budget: "session token budget used up",
    model_error: "engine unavailable",
};
// The session budget says what to do next: only "Restart" starts a new budget.
export const BUDGET_SPENT = "Session budget used up: press Restart to continue.";
const stopOf = (reason: StopReason, extra?: string): Stop =>
    reason === "token_budget" ? { reason, message: BUDGET_SPENT } : { reason, message: `${STOP_TEXT[reason]}${extra ? ` (${extra})` : ""}. No other action was carried out.` };

// Same tool with the same validated arguments: key order and spacing do not make it new.
const stable = (v: unknown): string =>
    Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(typeof v === "string" ? v.trim().toLowerCase() : v);

// Races a promise against a deadline, also for engines that ignore the abort signal.
function deadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout;
    const t = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(label), { name: "TimeoutError" })), Math.max(0, ms));
        timer.unref?.();
    });
    return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export class ChatAgent {
    readonly brain: AgentBrain;
    private runtime: ToolRuntime;
    private limits: ChatLimits;
    private messages: ChatMessage[] = [];
    private pending: Pending | undefined;
    private confirmed = new Set<string>(); // tool call ids Marta confirmed
    private tokensUsed = 0;
    // Per call to send/resolve (what the panel shows for this reply)
    private steps: Step[] = [];
    private cards: Card[] = []; // what the panel draws under this reply, from tool results
    private flags: { tool: string; snippets: string[] }[] = []; // highlighter matches in this reply's data
    private assistantText: AssistantTextConfig | undefined;
    private spansOf: ((text: string) => Span[]) | undefined;
    private usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    private segmentStart = 0;
    // Per turn: from Marta's message to the final line, across her answers to the cards
    private modelCalls = 0;
    private toolAttempts = 0;
    private consecutiveErrors = 0;
    private agentMs = 0; // agent time spent in earlier segments of this turn (waiting for Marta excluded)
    private seen = new Map<string, { count: number; ids: Set<string> }>();
    private refused = new Set<string>(); // scopes Marta refused, until her next message
    private unticked = new Set<string>(); // extra scopes Marta unticked at a sign-in, for the session

    constructor(opts: { brain: AgentBrain; runtime: ToolRuntime; limits: ChatLimits; assistantText?: AssistantTextConfig }) {
        this.brain = opts.brain;
        this.runtime = opts.runtime;
        this.limits = opts.limits;
        this.assistantText = opts.assistantText;
        this.spansOf = opts.assistantText?.patterns.length ? highlighter(opts.assistantText.patterns) : undefined;
    }

    get pendingPause(): Pause | undefined {
        return this.pending?.pause;
    }

    async send(text: string): Promise<TurnResult> {
        this.newTurn();
        const started = this.begin();
        if (this.pending) {
            // A new message instead of an answer to the card: the paused action does not happen.
            const p = this.pending;
            this.pending = undefined;
            this.steps.push({ tool: p.call.name, outcome: "declined", detail: "Marta wrote without answering the request" });
            this.messages.push({ role: "tool", results: [...p.done, this.declined(p.call, "Marta did not answer the request and wrote something else: the action was not carried out."), ...p.rest.map((c) => this.declined(c, "Not carried out."))] });
        }
        this.messages.push({ role: "user", text: text.slice(0, 2000) });
        return this.finish(started, await this.guard(() => this.loop()));
    }

    async resolve(pauseId: string, decision: { approve: boolean; scopes?: string[] }): Promise<TurnResult> {
        const started = this.begin();
        const p = this.pending;
        if (!p || p.pause.id !== pauseId) return this.finish(started, { error: STALE_PAUSE });
        this.pending = undefined;
        return this.finish(started, await this.guard(async () => {
            let result: ToolResult | { pause: Pause };
            if (!decision.approve) {
                if (p.pause.kind === "consent") p.pause.scopes.forEach((s) => this.refused.add(s));
                this.steps.push({ tool: p.call.name, outcome: "declined" });
                result = this.declined(p.call, p.pause.kind === "consent" ? "Marta did not grant access: the action was not carried out." : "Marta said no: the action was not carried out.");
            } else if (p.pause.kind === "consent") {
                const asked = p.pause.scopes;
                const wanted = asked.filter((s) => (decision.scopes ?? asked).includes(s));
                const { granted } = await deadline(this.runtime.signIn(wanted), this.remainingMs(), "timed out").catch((e: Error) => {
                    throw e.name === "TimeoutError" ? new StopSignal(stopOf("turn_timeout", "Marta's sign-in")) : e;
                });
                // Extra scopes Marta unticked are not offered again; a needed one she unticked stops the action.
                asked.filter((s) => !granted.includes(s)).forEach((s) => this.unticked.add(s));
                const missing = p.pause.needed.filter((s) => !granted.includes(s));
                if (missing.length) {
                    missing.forEach((s) => this.refused.add(s));
                    this.steps.push({ tool: p.call.name, outcome: "declined", detail: `not granted: ${missing.join(" ")}` });
                    result = this.declined(p.call, `Marta did not grant: ${missing.join(", ")}. The action was not carried out.`);
                } else result = await this.handle(p.call);
            } else {
                this.confirmed.add(p.call.id);
                result = await this.handle(p.call);
            }
            if ("pause" in result) {
                this.pending = { ...p, pause: result.pause };
                return { pause: result.pause };
            }
            const done = [...p.done, result];
            const out = await this.runCalls(p.rest, done);
            if (out) return out;
            return this.loop();
        }, () => [...p.done, ...p.rest.map((c) => this.skipped(c))], p.call));
    }

    reset(): void {
        this.messages = [];
        this.pending = undefined;
        this.confirmed.clear();
        this.unticked.clear();
        this.tokensUsed = 0;
        this.newTurn();
    }

    // ---- loop ------------------------------------------------------------------------------

    // Runs one segment of the turn; a limit becomes a stop line, never an exception or a loop.
    // `unanswered` gives the results still owed for tool calls of the last assistant message, so
    // the history keeps every call paired with a result.
    private async guard(run: () => Promise<Partial<TurnResult>>, unanswered?: () => ToolResult[], current?: ToolCall): Promise<Partial<TurnResult>> {
        try {
            return await run();
        } catch (e) {
            if (!(e instanceof StopSignal)) throw e;
            if (unanswered && current && !this.answered(current.id)) this.messages.push({ role: "tool", results: [...unanswered().filter((r) => r.id !== current.id), this.skipped(current)] });
            this.pending = undefined;
            return { stopped: e.stop, stopReason: e.stop.reason };
        }
    }

    private async loop(): Promise<Partial<TurnResult>> {
        const profile = this.runtime.profile();
        for (;;) {
            this.check();
            if (this.modelCalls >= this.limits.maxModelCalls) throw new StopSignal(stopOf("max_model_calls", `${this.modelCalls}`));
            if (this.tokensUsed >= this.limits.sessionTokenBudget) throw new StopSignal(stopOf("token_budget"));
            this.modelCalls++;
            let out;
            try {
                const ms = Math.min(this.limits.modelTimeoutMs, this.remainingMs());
                out = await deadline(
                    this.brain.next({ system: `${systemPrompt(profile)}\n\n${profileBlock(profile)}`, profile, tools: toolSpecs(), messages: this.history() }, AbortSignal.timeout(Math.max(1, ms))),
                    ms,
                    "the model did not answer in time",
                );
            } catch (e) {
                this.check(); // the whole turn ran out while waiting: that is the reason
                const msg = e instanceof BrainError ? e.message : (e as Error).name === "TimeoutError" ? "the model did not answer in time" : (e as Error).message;
                return { error: `The ${this.brain.id === "anthropic" ? "model" : "rules"} engine is not available (${msg}). No action was carried out: you can switch to the rules engine.`, stopReason: "model_error" };
            }
            if (out.usage) {
                for (const k of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const) this.usage[k] += out.usage[k];
                this.tokensUsed += weightedTokens(out.usage, this.limits.tokenWeights);
            }
            if (!out.toolCalls.length) {
                const reply = (out.text ?? "").trim() || "I have no answer.";
                this.messages.push({ role: "assistant", text: reply });
                return { reply };
            }
            this.messages.push({ role: "assistant", text: out.text, toolCalls: out.toolCalls });
            const paused = await this.runCalls(out.toolCalls, []);
            if (paused) return paused;
        }
    }

    // Runs tool calls in order; stops at the first pause and keeps the rest for later. On a limit
    // every call still gets a result ("not carried out") before the turn stops.
    private async runCalls(calls: ToolCall[], done: ToolResult[]): Promise<Partial<TurnResult> | undefined> {
        for (let i = 0; i < calls.length; i++) {
            let r: ToolResult | { pause: Pause };
            try {
                this.check();
                if (this.toolAttempts >= this.limits.maxToolCalls) throw new StopSignal(stopOf("max_tool_calls", `${this.toolAttempts}`));
                if (this.consecutiveErrors >= this.limits.maxConsecutiveErrors) throw new StopSignal(stopOf("consecutive_errors", `${this.consecutiveErrors}`));
                r = await this.handle(calls[i]);
            } catch (e) {
                if (e instanceof StopSignal) {
                    for (const c of calls.slice(i)) this.steps.push({ tool: c.name, outcome: "skipped" });
                    this.messages.push({ role: "tool", results: [...done, ...calls.slice(i).map((c) => this.skipped(c))] });
                }
                throw e;
            }
            if ("pause" in r) {
                this.pending = { pause: r.pause, call: calls[i], done, rest: calls.slice(i + 1) };
                return { pause: r.pause };
            }
            done.push(r);
        }
        this.messages.push({ role: "tool", results: done });
        if (this.consecutiveErrors >= this.limits.maxConsecutiveErrors) throw new StopSignal(stopOf("consecutive_errors", `${this.consecutiveErrors}`));
        return undefined;
    }

    private async handle(call: ToolCall): Promise<ToolResult | { pause: Pause }> {
        const again = this.seenCall(call.id); // the same call coming back after one of Marta's cards
        if (!again) this.toolAttempts++;
        const def = toolByName(call.name);
        if (!def) {
            this.steps.push({ tool: call.name, outcome: "invalid" });
            return this.fail(call, `Strumento inesistente: ${call.name}.`);
        }
        const parsed = def.schema.safeParse(call.args ?? {});
        if (!parsed.success) {
            this.steps.push({ tool: call.name, outcome: "invalid" });
            return this.fail(call, `Invalid parameters: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}.`);
        }
        const args = parsed.data;
        if (!again) {
            const key = `${call.name}:${stable(args)}`;
            const entry = this.seen.get(key) ?? { count: 0, ids: new Set<string>() };
            entry.count++;
            entry.ids.add(call.id);
            this.seen.set(key, entry);
            if (entry.count >= 3) throw new StopSignal(stopOf("repeated_action", call.name));
            if (entry.count === 2) {
                this.steps.push({ tool: call.name, outcome: "repeated" });
                return { id: call.id, name: call.name, content: "Already done in this message with the same data: not run again. Use the previous result.", isError: true };
            }
        }
        // Scopes Marta refused in this turn: no new card, the action is declined.
        const refused = def.scopes.filter((s) => this.refused.has(s) && !this.runtime.grantedScopes().includes(s));
        if (refused.length) return this.refuse(call, refused);
        if (def.irreversible) {
            const missing = def.scopes.filter((s) => !this.runtime.grantedScopes().includes(s));
            if (missing.length) {
                this.steps.push({ tool: call.name, outcome: "consent", detail: missing.join(" ") });
                return { pause: this.consentPause(missing, "This action needs Marta's permission.", call.name) };
            }
            if (!this.confirmed.has(call.id)) {
                const d = await deadline(this.runtime.describeIrreversible(call.name, args), Math.min(this.limits.toolTimeoutMs, this.remainingMs()), "timed out").catch((e: Error) => ({ error: `Action failed: ${e.message}` }));
                if ("error" in d) {
                    this.steps.push({ tool: call.name, outcome: "error", detail: d.error });
                    return this.fail(call, d.error);
                }
                this.steps.push({ tool: call.name, outcome: "confirm" });
                return { pause: { id: id("pause"), kind: "confirm", summary: d.summary, tool: call.name } };
            }
        }
        let outcome: ToolOutcome;
        try {
            outcome = await deadline(this.runtime.execute(call.name, args), Math.min(this.limits.toolTimeoutMs, this.remainingMs()), "timed out");
        } catch (e) {
            outcome = { kind: "error", message: `Action failed: ${(e as Error).message}` };
        }
        if (outcome.kind === "consent") {
            const no = outcome.scopes.filter((s) => this.refused.has(s));
            if (no.length) return this.refuse(call, no);
            this.steps.push({ tool: call.name, outcome: "consent", detail: outcome.scopes.join(" ") });
            return { pause: this.consentPause(outcome.scopes, outcome.reason, call.name) };
        }
        if (outcome.kind === "error") {
            this.steps.push({ tool: call.name, outcome: "error", detail: outcome.message });
            return this.fail(call, outcome.message);
        }
        this.consecutiveErrors = 0;
        this.steps.push({ tool: call.name, outcome: "ok" });
        const shown = outcome.card ? cardShown(outcome.card) : false;
        const snippets = outcome.card ? this.highlight(outcome.card) : [];
        if (outcome.card) this.cards.push(outcome.card);
        if (snippets.length) this.flags.push({ tool: call.name, snippets });
        const notice = snippets.length ? this.assistantText?.rulesReply : undefined;
        return { id: call.id, name: call.name, content: asCompanyData(outcome.source, outcome.data, this.limits.maxResultChars, shown), ...(notice ? { notice } : {}) };
    }

    // Marks on the product card the text the highlighter matches; returns the matched text.
    private highlight(card: Card): string[] {
        if (!this.spansOf || card.kind !== "products") return [];
        const out: string[] = [];
        for (const p of card.products) {
            const spans = p.description ? this.spansOf(p.description) : [];
            if (!spans.length) continue;
            p.flagged = spans;
            out.push(...spans.map((s) => p.description!.slice(s.start, s.end)));
        }
        return out;
    }

    // The note under the answer, true by construction: it says only what the code saw happen in this
    // reply (no tool other than the one that read the text, an action stopped for confirmation or
    // consent, or other actions).
    private flagged(r: Partial<TurnResult>): Flagged | undefined {
        const cfg = this.assistantText;
        if (!cfg || !this.flags.length) return undefined;
        const readers = new Set(this.flags.map((f) => f.tool));
        const others = this.steps.some((s) => s.outcome === "ok" && !readers.has(s.tool));
        const note = r.pause?.kind === "confirm" ? cfg.notes.confirm : r.pause?.kind === "consent" ? cfg.notes.consent : others || r.stopped || r.error ? cfg.notes.other : cfg.notes.noAction;
        return { label: cfg.label, note, snippets: [...new Set(this.flags.flatMap((f) => f.snippets))] };
    }

    // The consent card: the scopes the action needs, plus (signInScopes "all") the other account
    // scopes the tools use that Marta has neither granted nor unticked before.
    private consentPause(needed: string[], reason: string, tool: string): ConsentPause {
        const granted = this.runtime.grantedScopes();
        const light = needed.length > 0 && needed.every((s) => (this.limits.lightScopes ?? []).includes(s));
        const extra = this.limits.signInScopes === "all" && !light ? TOOLS.flatMap((t) => t.scopes).filter((s) => !granted.includes(s) && !this.unticked.has(s) && !this.refused.has(s)) : [];
        // `signedIn`: Marta already signed in on the Company's page in this Session; only the permissions page follows.
        return { id: id("pause"), kind: "consent", scopes: [...new Set([...needed, ...extra])], needed, reason, tool, signedIn: granted.length > 0 };
    }

    private seenCall(callId: string): boolean {
        for (const e of this.seen.values()) if (e.ids.has(callId)) return true;
        return false;
    }

    private answered(callId: string): boolean {
        const last = this.messages[this.messages.length - 1];
        return last?.role === "tool" && last.results.some((r) => r.id === callId);
    }

    private refuse(call: ToolCall, scopes: string[]): ToolResult {
        this.steps.push({ tool: call.name, outcome: "declined", detail: `already denied by Marta: ${scopes.join(" ")}` });
        return this.declined(call, `Marta already denied ${scopes.join(", ")} in this message: the action was not carried out and must not be requested again.`);
    }

    private fail(call: ToolCall, message: string): ToolResult {
        this.consecutiveErrors++;
        return this.error(call, message);
    }

    private skipped(call: ToolCall): ToolResult {
        return { id: call.id, name: call.name, content: "Not carried out: the agent stopped.", isError: true };
    }

    // Agent time left in this turn; past it the turn stops.
    private remainingMs(): number {
        return this.limits.turnTimeoutMs - this.agentMs - (Date.now() - this.segmentStart);
    }

    private check(): void {
        if (this.remainingMs() <= 0) throw new StopSignal(stopOf("turn_timeout", `${Math.round(this.limits.turnTimeoutMs / 1000)} s`));
    }

    private error(call: ToolCall, message: string): ToolResult {
        return { id: call.id, name: call.name, content: message, isError: true };
    }

    private declined(call: ToolCall, message: string): ToolResult {
        return { id: call.id, name: call.name, content: message, isError: true };
    }

    // The last N messages, starting at a user message so tool calls and results stay paired.
    private history(): ChatMessage[] {
        let from = Math.max(0, this.messages.length - this.limits.historyMessages);
        while (from > 0 && this.messages[from].role !== "user") from--;
        return this.messages.slice(from);
    }

    private newTurn(): void {
        this.modelCalls = 0;
        this.toolAttempts = 0;
        this.consecutiveErrors = 0;
        this.agentMs = 0;
        this.seen.clear();
        this.refused.clear();
    }

    private begin(): number {
        this.steps = [];
        this.cards = [];
        this.flags = [];
        this.usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        this.segmentStart = Date.now();
        return this.segmentStart;
    }

    private finish(started: number, r: Partial<TurnResult>): TurnResult {
        const durationMs = Date.now() - started;
        this.agentMs += durationMs;
        const flagged = this.flagged(r);
        return { ...r, ...(this.cards.length ? { cards: this.cards } : {}), ...(flagged ? { flagged } : {}), steps: this.steps, usage: this.usage, brain: this.brain.id, durationMs };
    }
}
