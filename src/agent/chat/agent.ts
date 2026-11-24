// The chat loop: one agent, a short tool loop, two pauses that only Marta can resolve.
//   model proposes tool calls → schema check → policy:
//     irreversible → scopes present? else consent pause → confirmation pause (text built by code)
//     otherwise    → act; a Company challenge (401/403 with scope) becomes a consent pause
//   → redacted, labelled result back to the model → until an answer or a budget runs out.
// Fail closed: an engine error or timeout stops the turn before any further action.
import { randomBytes } from "node:crypto";
import { type AgentBrain, type BrandProfile, type ChatMessage, type ToolCall, type ToolResult, type Usage, BrainError } from "./brain.ts";
import { asCompanyData } from "./redact.ts";
import { profileBlock, systemPrompt, toolByName, toolSpecs } from "./tools.ts";

export type ToolOutcome = { kind: "ok"; data: unknown; source: string } | { kind: "error"; message: string } | { kind: "consent"; scopes: string[]; reason: string };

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

export type ChatLimits = { maxToolCalls: number; modelTimeoutMs: number; toolTimeoutMs: number; sessionTokenBudget: number; historyMessages: number; maxResultChars: number };

export type ConsentPause = { id: string; kind: "consent"; scopes: string[]; reason: string; tool: string };
export type ConfirmPause = { id: string; kind: "confirm"; summary: string; tool: string };
export type Pause = ConsentPause | ConfirmPause;
export type Step = { tool: string; outcome: "ok" | "error" | "consent" | "confirm" | "declined" | "invalid"; detail?: string };
export type TurnResult = { reply?: string; pause?: Pause; steps: Step[]; error?: string; usage: Usage; brain: AgentBrain["id"]; durationMs: number };

type Pending = { pause: Pause; call: ToolCall; done: ToolResult[]; rest: ToolCall[] };

const id = (p: string) => `${p}_${randomBytes(6).toString("base64url")}`;

export class ChatAgent {
    readonly brain: AgentBrain;
    private runtime: ToolRuntime;
    private limits: ChatLimits;
    private messages: ChatMessage[] = [];
    private pending: Pending | undefined;
    private confirmed = new Set<string>(); // tool call ids Marta confirmed
    private tokensUsed = 0;
    // Per-turn state
    private steps: Step[] = [];
    private usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    private toolCalls = 0;

    constructor(opts: { brain: AgentBrain; runtime: ToolRuntime; limits: ChatLimits }) {
        this.brain = opts.brain;
        this.runtime = opts.runtime;
        this.limits = opts.limits;
    }

    get pendingPause(): Pause | undefined {
        return this.pending?.pause;
    }

    async send(text: string): Promise<TurnResult> {
        const started = this.begin();
        if (this.pending) {
            // A new message instead of an answer to the card: the paused action does not happen.
            const p = this.pending;
            this.pending = undefined;
            this.steps.push({ tool: p.call.name, outcome: "declined", detail: "Marta ha scritto senza rispondere alla richiesta" });
            this.messages.push({ role: "tool", results: [...p.done, this.declined(p.call, "Marta non ha risposto alla richiesta e ha scritto altro: l'azione non è stata eseguita."), ...p.rest.map((c) => this.declined(c, "Non eseguito."))] });
        }
        this.messages.push({ role: "user", text: text.slice(0, 2000) });
        return this.finish(started, await this.loop());
    }

    async resolve(pauseId: string, decision: { approve: boolean; scopes?: string[] }): Promise<TurnResult> {
        const started = this.begin();
        const p = this.pending;
        if (!p || p.pause.id !== pauseId) return this.finish(started, { error: "Questa richiesta non è più attiva." });
        this.pending = undefined;
        let result: ToolResult | { pause: Pause };
        if (!decision.approve) {
            this.steps.push({ tool: p.call.name, outcome: "declined" });
            result = this.declined(p.call, p.pause.kind === "consent" ? "Marta non ha concesso l'accesso: non chiederlo di nuovo in questo messaggio." : "Marta ha detto no: l'azione non è stata eseguita.");
        } else if (p.pause.kind === "consent") {
            const asked = p.pause.scopes;
            const wanted = asked.filter((s) => (decision.scopes ?? asked).includes(s));
            const { granted } = await this.runtime.signIn(wanted);
            const missing = asked.filter((s) => !granted.includes(s));
            if (missing.length) {
                this.steps.push({ tool: p.call.name, outcome: "declined", detail: `non concesso: ${missing.join(" ")}` });
                result = this.declined(p.call, `Marta non ha concesso: ${missing.join(", ")}. L'azione non è stata eseguita.`);
            } else result = await this.handle(p.call);
        } else {
            this.confirmed.add(p.call.id);
            result = await this.handle(p.call);
        }
        if ("pause" in result) {
            this.pending = { ...p, pause: result.pause };
            return this.finish(started, { pause: result.pause });
        }
        const done = [...p.done, result];
        const out = await this.runCalls(p.rest, done);
        if (out) return this.finish(started, out);
        return this.finish(started, await this.loop());
    }

    reset(): void {
        this.messages = [];
        this.pending = undefined;
        this.confirmed.clear();
        this.tokensUsed = 0;
    }

    // ---- loop ------------------------------------------------------------------------------

    private async loop(): Promise<Partial<TurnResult>> {
        const profile = this.runtime.profile();
        for (;;) {
            if (this.toolCalls >= this.limits.maxToolCalls) return { reply: `Mi fermo qui: ho già fatto ${this.toolCalls} azioni per questo messaggio, il massimo previsto. Dimmi se vuoi che continui.` };
            if (this.tokensUsed >= this.limits.sessionTokenBudget) return { error: "Budget di token della sessione esaurito: premi Ricomincia o usa la modalità a regole." };
            let out;
            try {
                out = await this.brain.next(
                    { system: `${systemPrompt(profile)}\n\n${profileBlock(profile)}`, profile, tools: toolSpecs(), messages: this.history() },
                    AbortSignal.timeout(this.limits.modelTimeoutMs),
                );
            } catch (e) {
                const msg = e instanceof BrainError ? e.message : (e as Error).name === "TimeoutError" ? "il modello non ha risposto in tempo" : (e as Error).message;
                return { error: `Il motore ${this.brain.id === "anthropic" ? "del modello" : "a regole"} non è disponibile (${msg}). Nessuna azione è stata eseguita: puoi passare alla modalità a regole.` };
            }
            if (out.usage) {
                for (const k of ["inputTokens", "outputTokens", "cacheReadTokens"] as const) this.usage[k] += out.usage[k];
                this.tokensUsed += out.usage.inputTokens + out.usage.outputTokens;
            }
            if (!out.toolCalls.length) {
                const reply = (out.text ?? "").trim() || "Non ho una risposta.";
                this.messages.push({ role: "assistant", text: reply });
                return { reply };
            }
            this.messages.push({ role: "assistant", text: out.text, toolCalls: out.toolCalls });
            const paused = await this.runCalls(out.toolCalls, []);
            if (paused) return paused;
        }
    }

    // Runs tool calls in order; stops at the first pause and keeps the rest for later.
    private async runCalls(calls: ToolCall[], done: ToolResult[]): Promise<Partial<TurnResult> | undefined> {
        for (let i = 0; i < calls.length; i++) {
            const r = await this.handle(calls[i]);
            if ("pause" in r) {
                this.pending = { pause: r.pause, call: calls[i], done, rest: calls.slice(i + 1) };
                return { pause: r.pause };
            }
            done.push(r);
        }
        this.messages.push({ role: "tool", results: done });
        return undefined;
    }

    private async handle(call: ToolCall): Promise<ToolResult | { pause: Pause }> {
        const def = toolByName(call.name);
        if (!def) {
            this.steps.push({ tool: call.name, outcome: "invalid" });
            return this.error(call, `Strumento inesistente: ${call.name}.`);
        }
        const parsed = def.schema.safeParse(call.args ?? {});
        if (!parsed.success) {
            this.steps.push({ tool: call.name, outcome: "invalid" });
            return this.error(call, `Parametri non validi: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}.`);
        }
        const args = parsed.data;
        if (def.irreversible) {
            const missing = def.scopes.filter((s) => !this.runtime.grantedScopes().includes(s));
            if (missing.length) {
                this.steps.push({ tool: call.name, outcome: "consent", detail: missing.join(" ") });
                return { pause: { id: id("pause"), kind: "consent", scopes: missing, reason: "Per questa azione serve il permesso di Marta.", tool: call.name } };
            }
            if (!this.confirmed.has(call.id)) {
                const d = await this.runtime.describeIrreversible(call.name, args);
                if ("error" in d) {
                    this.steps.push({ tool: call.name, outcome: "error", detail: d.error });
                    return this.error(call, d.error);
                }
                this.steps.push({ tool: call.name, outcome: "confirm" });
                return { pause: { id: id("pause"), kind: "confirm", summary: d.summary, tool: call.name } };
            }
        }
        this.toolCalls++;
        let outcome: ToolOutcome;
        try {
            outcome = await Promise.race([
                this.runtime.execute(call.name, args),
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error("tempo scaduto")), this.limits.toolTimeoutMs).unref()),
            ]);
        } catch (e) {
            outcome = { kind: "error", message: `Azione non riuscita: ${(e as Error).message}` };
        }
        if (outcome.kind === "consent") {
            this.steps.push({ tool: call.name, outcome: "consent", detail: outcome.scopes.join(" ") });
            return { pause: { id: id("pause"), kind: "consent", scopes: outcome.scopes, reason: outcome.reason, tool: call.name } };
        }
        if (outcome.kind === "error") {
            this.steps.push({ tool: call.name, outcome: "error", detail: outcome.message });
            return this.error(call, outcome.message);
        }
        this.steps.push({ tool: call.name, outcome: "ok" });
        return { id: call.id, name: call.name, content: asCompanyData(outcome.source, outcome.data, this.limits.maxResultChars) };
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

    private begin(): number {
        this.steps = [];
        this.usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
        this.toolCalls = 0;
        return Date.now();
    }

    private finish(started: number, r: Partial<TurnResult>): TurnResult {
        return { ...r, steps: this.steps, usage: this.usage, brain: this.brain.id, durationMs: Date.now() - started };
    }
}
