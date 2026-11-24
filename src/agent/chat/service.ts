// Chat session for the control panel: one conversation at a time (single-user demo), sharing the
// environment with the guided scenarios. Every call goes through the trace (sequence diagram) and
// the Company's audit; each turn adds its own metrics to the audit.
import { randomBytes } from "node:crypto";
import type { AppConfig } from "../../shared/config.ts";
import type { AuditPort } from "../../shared/audit.ts";
import type { ScenarioRunner } from "../runner.ts";
import { Trace, type CallRecord } from "../trace.ts";
import { ChatAgent, type TurnResult } from "./agent.ts";
import { AnthropicBrain } from "./anthropic-brain.ts";
import type { AgentBrain } from "./brain.ts";
import { PoppyRuntime } from "./poppy-runtime.ts";
import { RulesBrain } from "./rules-brain.ts";

export type ChatItem = { kind: "chat"; at: string; turnId: string; type: "user" | "reply" | "consent" | "confirm" | "error" | "stopped"; agent: string; text: string; scopes?: string[]; client?: string };
export type ChatSettings = { agent: string; brand: string; brain: AgentBrain["id"] };
export type ChatReply = TurnResult & { turnId?: string; calls: CallRecord[]; summary: { calls: number; signIn: boolean; scopes: string[]; refusals: number } };

export class ChatService {
    private config: AppConfig;
    private runner: ScenarioRunner;
    private audit: AuditPort;
    private emit: (item: ChatItem | { kind: "call"; scenario: string; call: CallRecord } | { kind: "scenario"; id: string; status: string }) => void;
    private anthropic: AnthropicBrain;
    private settings: ChatSettings;
    private agent: ChatAgent | undefined;
    private trace: Trace | undefined;

    constructor(opts: { config: AppConfig; runner: ScenarioRunner; audit: AuditPort; emit: ChatService["emit"]; apiKey: string | undefined; workspaceId?: string }) {
        this.config = opts.config;
        this.runner = opts.runner;
        this.audit = opts.audit;
        this.emit = opts.emit;
        const c = opts.config.chat;
        this.anthropic = new AnthropicBrain({ apiKey: opts.apiKey, workspaceId: opts.workspaceId, model: c.model, apiUrl: c.apiUrl, apiVersion: c.apiVersion, maxOutputTokens: c.maxOutputTokens });
        this.settings = { agent: "demo-agent", brand: opts.config.brandsResolved[0].id, brain: this.anthropic.available ? c.defaultBrain : "rules" };
    }

    info() {
        return {
            llmAvailable: this.anthropic.available,
            model: this.config.chat.model,
            suggestions: this.config.chat.suggestions,
            settings: this.settings,
            agents: this.config.agents.map((a) => ({ id: a.id, name: a.name })),
            brands: this.config.brandsResolved.map((b) => ({ id: b.id, name: b.name })),
            pause: this.agent?.pendingPause,
        };
    }

    // Starts a new chat (Ricomincia): the environment goes back to the seed, history is cleared.
    async restart(settings: Partial<ChatSettings>): Promise<ReturnType<ChatService["info"]>> {
        const next = { ...this.settings, ...settings };
        if (!this.config.agents.some((a) => a.id === next.agent)) throw new Error("agente sconosciuto");
        if (!this.config.brandsResolved.some((b) => b.id === next.brand)) throw new Error("brand sconosciuto");
        if (next.brain === "anthropic" && !this.anthropic.available) next.brain = "rules";
        this.settings = next;
        await this.runner.reset();
        this.agent = undefined;
        this.trace = undefined;
        return this.info();
    }

    // `client`: the panel that sent it, so other panels on the same stack can say so.
    async message(text: string, client?: string): Promise<ChatReply> {
        return this.turn(text, (a) => a.send(text), client);
    }

    async resolve(pauseId: string, approve: boolean, scopes?: string[]): Promise<ChatReply> {
        return this.turn(undefined, (a) => a.resolve(pauseId, { approve, scopes }));
    }

    private brain(): AgentBrain {
        return this.settings.brain === "anthropic" ? this.anthropic : new RulesBrain();
    }

    private async ensureAgent(): Promise<ChatAgent> {
        if (this.agent) return this.agent;
        const identity = this.runner.agent(this.settings.agent);
        if (!identity) throw new Error("agente non configurato");
        const trace = new Trace((c) => this.emit({ kind: "call", scenario: "CHAT", call: c }));
        const runtime = await PoppyRuntime.create({
            config: this.config,
            identity,
            brandId: this.settings.brand,
            http: this.runner.httpFor(trace, identity),
            browser: () => this.runner.userBrowser(trace),
        });
        const c = this.config.chat;
        this.trace = trace;
        this.agent = new ChatAgent({ brain: this.brain(), runtime, limits: c });
        return this.agent;
    }

    // One turn = Marta's line, the protocol calls it causes, then one final line (answer, consent
    // request, confirmation or error). The chat and the diagram show the same sequence: every line
    // carries the turn id, and the HTTP reply carries it too.
    private turn(userText: string | undefined, act: (a: ChatAgent) => Promise<TurnResult>, client?: string): Promise<ChatReply> {
        return this.runner.exclusive(async () => {
            const turnId = `turn_${randomBytes(6).toString("base64url")}`;
            const agentName = this.runner.agent(this.settings.agent)?.name ?? "Personal Agent";
            const line = (item: Omit<ChatItem, "kind" | "at" | "agent" | "turnId">) => this.emit({ kind: "chat", at: new Date().toISOString(), agent: agentName, turnId, ...item });
            if (!this.agent) this.emit({ kind: "scenario", id: "CHAT", status: "running" }); // a new act in the diagram
            if (userText) line({ type: "user", text: userText, ...(client ? { client } : {}) });
            let r: TurnResult;
            let before = 0;
            try {
                const agent = await this.ensureAgent();
                before = this.trace!.calls.length;
                r = await act(agent);
            } catch (e) {
                // Discovery or trust failed: no engine is involved and nothing is done.
                r = { error: `Non riesco a collegarmi al negozio: ${(e as Error).message}`, steps: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }, brain: this.settings.brain, durationMs: 0 };
            }
            if (r.pause?.kind === "consent") line({ type: "consent", text: "", scopes: r.pause.scopes });
            else if (r.pause?.kind === "confirm") line({ type: "confirm", text: r.pause.summary });
            else if (r.stopped) line({ type: "stopped", text: r.stopped.message });
            else if (r.error) line({ type: "error", text: r.error });
            else line({ type: "reply", text: r.reply ?? "" });
            this.audit.emit({
                action: "chat.turn",
                outcome: r.error || r.stopped ? "error" : "ok",
                detail: `motore ${r.brain} · strumenti ${r.steps.map((s) => `${s.tool}:${s.outcome}`).join(", ") || "nessuno"} · token ${r.usage.inputTokens}→${r.usage.outputTokens} (cache ${r.usage.cacheReadTokens}) · ${r.durationMs} ms${r.pause ? ` · pausa ${r.pause.kind}` : ""}${r.stopReason ? ` · stop_reason ${r.stopReason}` : ""}`,
            });
            return { ...this.reply(r, before), turnId };
        });
    }

    private reply(r: TurnResult, before: number): ChatReply {
        const calls = this.trace ? this.trace.calls.slice(before) : [];
        const scopes = [...new Set(r.steps.filter((s) => s.outcome === "consent" && s.detail).flatMap((s) => s.detail!.split(" ")))];
        return {
            ...r,
            calls,
            summary: {
                calls: calls.length,
                signIn: calls.some((c) => c.actor === "Browser di Marta"),
                scopes,
                refusals: calls.filter((c) => typeof c.status === "number" && c.status >= 400).length,
            },
        };
    }
}
