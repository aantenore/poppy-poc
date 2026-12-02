// Demo runs: one per panel window, keyed by the window's client id. A run has its own chat (history,
// pending pauses, Session, tokens, settings) and its own diagram stream: its call records and chat
// lines, plus the Company's audit events about its own calls. An event is attributed by its sid
// (the run's Sessions) or, when it has none, by its request id (the Session JWT's jti); events about
// no run (sign-in pages, other clients) reach no window. Marta is the same user in every run, so the
// shop's data (orders, stock) is shared. Runs with no open window expire after `idleSeconds`; at most
// `maxRuns` exist at a time (chat.runs in the configuration).
import type { AppConfig } from "../../shared/config.ts";
import type { AuditEvent } from "../../shared/audit.ts";
import type { CallRecord } from "../trace.ts";
import type { ChatService, ChatSettings } from "./service.ts";

// `act`: the diagram starts over (a new chat, or a reset).
export type StreamItem = { kind: "call"; call: unknown } | { kind: "audit"; event: unknown } | { kind: "act"; status: "start" | "reset" } | { kind: "chat"; [k: string]: unknown };
type Send = (item: StreamItem) => void;

// Builds a run's chat: `emit` goes to that run's windows, `onSend` registers each outgoing call.
export type ChatFactory = (emit: (item: StreamItem) => void, onSend: (credentials: CallRecord["credentials"]) => void) => ChatService;

export class RunLimitError extends Error {}

class Run {
    readonly id: string;
    chat!: ChatService;
    readonly windows = new Set<Send>();
    private sids = new Set<string>();
    private requests = new Set<string>();
    lastSeen: number;
    private maxRequests: number;

    constructor(id: string, now: number, maxRequests: number) {
        this.id = id;
        this.lastSeen = now;
        this.maxRequests = maxRequests;
    }

    send(item: StreamItem): void {
        for (const w of this.windows) w(item);
    }

    // Called before each of the run's calls leaves.
    track(credentials: CallRecord["credentials"]): void {
        const claims = credentials.sessionJwt?.claims;
        if (typeof claims?.sid === "string") this.sids.add(claims.sid);
        if (typeof claims?.jti === "string") {
            this.requests.add(claims.jti);
            // Oldest first: a Set keeps insertion order.
            if (this.requests.size > this.maxRequests) this.requests.delete(this.requests.values().next().value!);
        }
    }

    owns(e: Pick<AuditEvent, "sid" | "requestId">): boolean {
        return e.sid ? this.sids.has(e.sid) : e.requestId ? this.requests.has(e.requestId) : false;
    }

    forget(): void {
        this.sids.clear();
        this.requests.clear();
    }
}

export class RunRegistry {
    private runs = new Map<string, Run>();
    private limits: AppConfig["chat"]["runs"];
    private create: ChatFactory;
    private now: () => number;

    constructor(opts: { limits: AppConfig["chat"]["runs"]; create: ChatFactory; now?: () => number }) {
        this.limits = opts.limits;
        this.create = opts.create;
        this.now = opts.now ?? Date.now;
    }

    get size(): number {
        return this.runs.size;
    }

    // The run of a window, created on first use. Throws RunLimitError when every slot is held by
    // a window that is still open.
    chat(id: string): ChatService {
        return this.run(id).chat;
    }

    // A window's live stream: what its run draws. Returns the function that closes it.
    open(id: string, send: Send): () => void {
        const run = this.run(id);
        run.windows.add(send);
        return () => {
            run.windows.delete(send);
            run.lastSeen = this.now();
        };
    }

    // Restart from one window: only its run starts over.
    async restart(id: string, settings: Partial<ChatSettings>): Promise<ReturnType<ChatService["info"]>> {
        const run = this.run(id);
        const info = await run.chat.restart(settings);
        run.forget();
        run.send({ kind: "act", status: "reset" });
        return info;
    }

    // The Company's audit event goes to the run whose call it is about, if any.
    route(event: AuditEvent): void {
        for (const run of this.runs.values()) {
            if (!run.owns(event)) continue;
            run.send({ kind: "audit", event });
            return;
        }
    }

    // Everything back to the seed (make reset): every run starts a new chat with the settings it had.
    resetAll(): void {
        for (const run of this.runs.values()) {
            const settings = run.chat.info().settings;
            this.fresh(run);
            void run.chat.restart(settings);
            run.send({ kind: "act", status: "reset" });
        }
    }

    // Drops runs with no open window, idle for longer than the configured time.
    sweep(): void {
        const cutoff = this.now() - this.limits.idleSeconds * 1000;
        for (const [id, run] of this.runs) if (!run.windows.size && run.lastSeen < cutoff) this.runs.delete(id);
    }

    private run(id: string): Run {
        const now = this.now();
        let run = this.runs.get(id);
        if (!run) {
            this.sweep();
            if (this.runs.size >= this.limits.maxRuns) this.evict();
            run = new Run(id, now, this.limits.trackedRequests);
            this.fresh(run);
            this.runs.set(id, run);
        }
        run.lastSeen = now;
        return run;
    }

    private fresh(run: Run): void {
        run.forget();
        run.chat = this.create(
            (item) => run.send(item),
            (c) => run.track(c),
        );
    }

    // The least recently used run with no open window makes room; none: the limit holds.
    private evict(): void {
        const closed = [...this.runs.values()].filter((r) => !r.windows.size).sort((a, b) => a.lastSeen - b.lastSeen);
        if (!closed.length) throw new RunLimitError(`At most ${this.limits.maxRuns} panel windows at a time: close one and try again.`);
        this.runs.delete(closed[0].id);
    }
}
