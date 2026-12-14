// One panel window's chat (a run, see runs.ts): its own conversation, pending pauses, Session,
// tokens and settings, with the demo's one Personal Agent and one shop. Turns of one run are one at
// a time; different runs work in parallel. Every call goes through the run's trace (its sequence
// diagram) and the Company's audit; each turn adds its own metrics to the audit.
import { randomBytes } from "node:crypto";
import type { AppConfig } from "../../shared/config.ts";
import type { AuditPort } from "../../shared/audit.ts";
import type { Environment } from "../environment.ts";
import { Trace, type CallRecord } from "../trace.ts";
import { ChatAgent, weightedTokens, type TurnResult } from "./agent.ts";
import { AnthropicBrain } from "./anthropic-brain.ts";
import type { AgentBrain } from "./brain.ts";
import type { ToolRuntime } from "./agent.ts";
import { PoppyRuntime, type CatalogChannel } from "./poppy-runtime.ts";
import { RulesBrain } from "./rules-brain.ts";

// `flagged`: the turn's shop data had text written for AI assistants; the diagram marks the reply that
// carried it.
export type ChatItem = { kind: "chat"; at: string; turnId: string; type: "user" | "reply" | "consent" | "confirm" | "error" | "stopped"; agent: string; text: string; scopes?: string[]; flagged?: { label: string; snippets: string[] } };
export type ChatSettings = { brain: AgentBrain["id"]; catalogChannel: CatalogChannel };
// Builds the tool runtime of a new chat from its trace (tests pass an in-memory one).
export type RuntimeFactory = (trace: Trace) => Promise<ToolRuntime>;
export type ChatReply = TurnResult & { turnId?: string; calls: CallRecord[]; summary: { calls: number; signIn: boolean; scopes: string[]; refusals: number } };

export class ChatService {
    private config: AppConfig;
    private env: Environment;
    private audit: AuditPort;
    private emit: (item: ChatItem | { kind: "call"; call: CallRecord } | { kind: "act"; status: "start" }) => void;
    private anthropic: AnthropicBrain;
    private settings: ChatSettings;
    private agent: ChatAgent | undefined;
    private trace: Trace | undefined;
    private onSend: ((credentials: CallRecord["credentials"]) => void) | undefined;
    private runtimeFactory: RuntimeFactory | undefined;
    private lock: Promise<unknown> = Promise.resolve();
    private martaBrowser: ReturnType<Environment["userBrowser"]> | undefined;

    // `onSend`: the credentials of each call before it leaves (the run attributes audit events with it).
    constructor(opts: { config: AppConfig; env: Environment; audit: AuditPort; emit: ChatService["emit"]; apiKey: string | undefined; workspaceId?: string; onSend?: (credentials: CallRecord["credentials"]) => void; runtime?: RuntimeFactory }) {
        this.config = opts.config;
        this.env = opts.env;
        this.audit = opts.audit;
        this.emit = opts.emit;
        this.onSend = opts.onSend;
        this.runtimeFactory = opts.runtime;
        const c = opts.config.chat;
        this.anthropic = new AnthropicBrain({ apiKey: opts.apiKey, workspaceId: opts.workspaceId, model: c.model, apiUrl: c.apiUrl, apiVersion: c.apiVersion, maxOutputTokens: c.maxOutputTokens });
        this.settings = { brain: this.anthropic.available ? c.defaultBrain : "rules", catalogChannel: c.catalogChannel };
    }

    info() {
        return {
            llmAvailable: this.anthropic.available,
            mcpAvailable: this.config.brandsResolved[0].interfaces.includes("mcp"),
            model: this.config.chat.model,
            suggestions: this.config.chat.suggestions,
            agent: this.config.agents[0].name,
            // Shown on the simulated login page in the panel; the password stays on the server.
            user: this.env.userName,
            settings: this.settings,
            pause: this.agent?.pendingPause,
        };
    }

    // Starts a new chat for this run (Restart): history, pauses, Session and tokens are dropped; the
    // shop's shared data (orders, stock) stays as it is. Waits for a turn in progress.
    async restart(settings: Partial<ChatSettings>): Promise<ReturnType<ChatService["info"]>> {
        // Fields left out (or undefined) keep their current value.
        const given = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined)) as Partial<ChatSettings>;
        const next = { ...this.settings, ...given };
        if (next.brain === "anthropic" && !this.anthropic.available) next.brain = "rules";
        return this.exclusive(async () => {
            this.settings = next;
            this.agent = undefined;
            this.trace = undefined;
            this.martaBrowser = undefined;
            return this.info();
        });
    }

    // The catalogue channel changes without a new chat: the next search uses it in the same Session.
    setCatalogChannel(channel: CatalogChannel): ReturnType<ChatService["info"]> {
        this.settings = { ...this.settings, catalogChannel: channel };
        return this.info();
    }

    async message(text: string): Promise<ChatReply> {
        return this.turn(text, (a) => a.send(text));
    }

    async resolve(pauseId: string, approve: boolean, scopes?: string[]): Promise<ChatReply> {
        return this.turn(undefined, (a) => a.resolve(pauseId, { approve, scopes }));
    }

    private brain(): AgentBrain {
        return this.settings.brain === "anthropic" ? this.anthropic : new RulesBrain();
    }

    private async ensureAgent(): Promise<ChatAgent> {
        if (this.agent) return this.agent;
        const trace = new Trace((c) => this.emit({ kind: "call", call: c }), this.onSend);
        const runtime = this.runtimeFactory ? await this.runtimeFactory(trace) : await this.poppyRuntime(trace);
        const c = this.config.chat;
        this.trace = trace;
        this.agent = new ChatAgent({ brain: this.brain(), runtime, limits: c, assistantText: c.assistantText });
        return this.agent;
    }

    // One turn = Marta's line, the protocol calls it causes, then one final line (answer, consent
    // request, confirmation or error). The chat and the diagram show the same sequence: every line
    // carries the turn id, and the HTTP reply carries it too.
    private turn(userText: string | undefined, act: (a: ChatAgent) => Promise<TurnResult>): Promise<ChatReply> {
        return this.exclusive(async () => {
            const turnId = `turn_${randomBytes(6).toString("base64url")}`;
            const agentName = this.config.agents[0].name;
            const line = (item: Omit<ChatItem, "kind" | "at" | "agent" | "turnId">) => this.emit({ kind: "chat", at: new Date().toISOString(), agent: agentName, turnId, ...item });
            if (!this.agent) this.emit({ kind: "act", status: "start" }); // a new act in the diagram
            if (userText) line({ type: "user", text: userText });
            let r: TurnResult;
            let before = 0;
            try {
                const agent = await this.ensureAgent();
                before = this.trace!.calls.length;
                r = await act(agent);
            } catch (e) {
                // Discovery or trust failed: no engine is involved and nothing is done.
                r = { error: `I cannot connect to the store: ${(e as Error).message}`, steps: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, brain: this.settings.brain, durationMs: 0 };
            }
            const flagged = r.flagged ? { flagged: { label: r.flagged.label, snippets: r.flagged.snippets } } : {};
            if (r.pause?.kind === "consent") line({ type: "consent", text: "", scopes: r.pause.scopes, ...flagged });
            else if (r.pause?.kind === "confirm") line({ type: "confirm", text: r.pause.summary, ...flagged });
            else if (r.stopped) line({ type: "stopped", text: r.stopped.message, ...flagged });
            else if (r.error) line({ type: "error", text: r.error, ...flagged });
            else line({ type: "reply", text: r.reply ?? "", ...flagged });
            this.audit.emit({
                action: "chat.turn",
                outcome: r.error || r.stopped ? "error" : "ok",
                detail: `engine ${r.brain} · tools ${r.steps.map((s) => `${s.tool}:${s.outcome}`).join(", ") || "none"} · tokens ${r.usage.inputTokens}→${r.usage.outputTokens} (cache read ${r.usage.cacheReadTokens}, written ${r.usage.cacheWriteTokens}; weighted ${Math.round(weightedTokens(r.usage, this.config.chat.tokenWeights))}) · ${r.durationMs} ms${r.pause ? ` · pause ${r.pause.kind}` : ""}${r.stopReason ? ` · stop_reason ${r.stopReason}` : ""}`,
            });
            return { ...this.reply(r, before), turnId };
        });
    }

    private poppyRuntime(trace: Trace): Promise<PoppyRuntime> {
        const identity = this.env.agent(this.config.agents[0].id);
        if (!identity) throw new Error("agent not configured");
        return PoppyRuntime.create({
            config: this.config,
            identity,
            brandId: this.config.brandsResolved[0].id,
            http: this.env.httpFor(trace, identity),
            // One browser for the run: Marta stays signed in on the Company's page, as in a real browser.
            browser: () => (this.martaBrowser ??= this.env.userBrowser(trace)),
            catalogChannel: () => this.settings.catalogChannel,
        });
    }

    // One turn or restart of this run at a time.
    private exclusive<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.lock.then(fn, fn);
        this.lock = next.catch(() => undefined);
        return next;
    }

    private reply(r: TurnResult, before: number): ChatReply {
        const calls = this.trace ? this.trace.calls.slice(before) : [];
        const scopes = [...new Set(r.steps.filter((s) => s.outcome === "consent" && s.detail).flatMap((s) => s.detail!.split(" ")))];
        return {
            ...r,
            calls,
            summary: {
                calls: calls.length,
                signIn: calls.some((c) => c.actor === "Marta's browser"),
                scopes,
                refusals: calls.filter((c) => typeof c.status === "number" && c.status >= 400).length,
            },
        };
    }
}
