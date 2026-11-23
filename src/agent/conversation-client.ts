// Personal Agent side of section 8: request IDs for safe retries, cursors, reading until working is
// false, handoff and close.
import type { CompanySession } from "./poppy-client.ts";
import { randomId } from "./signer.ts";
import type { AgentResponse } from "./http.ts";

export type Event = { id: string; type: string; message?: { role: string; author: { type: string; name?: string }; text?: string; data?: unknown }; handoff?: string; responder?: string; closed?: boolean; error?: string; scope?: string };
export type Read = { conversation_id: string; events: Event[]; cursor: string | null; has_more: boolean; working: boolean; handoff: string; responder: string; closed: boolean };

export class ConversationClient {
    private session: CompanySession;
    private endpoint: string;
    id: string | undefined;
    cursor: string | undefined;
    readonly seen: Event[] = [];
    state: Pick<Read, "working" | "handoff" | "responder" | "closed"> = { working: false, handoff: "none", responder: "agent", closed: false };

    constructor(session: CompanySession, endpoint: string) {
        this.session = session;
        this.endpoint = endpoint;
    }

    private apply(read: Read): Event[] {
        const fresh: Event[] = [];
        for (const e of read.events) if (!this.seen.some((s) => s.id === e.id)) {
            this.seen.push(e);
            fresh.push(e);
        }
        if (read.cursor) this.cursor = read.cursor;
        this.state = { working: read.working, handoff: read.handoff, responder: read.responder, closed: read.closed };
        return fresh;
    }

    private q(wait?: number): string {
        const p = new URLSearchParams();
        if (this.cursor) p.set("cursor", this.cursor);
        if (wait !== undefined) p.set("wait", String(wait));
        const s = p.toString();
        return s ? `?${s}` : "";
    }

    async start(text: string, opts: { requestId?: string; author?: "agent" | "human" } = {}): Promise<AgentResponse> {
        const res = await this.session.send("POST", `${this.endpoint}${this.q(10)}`, {
            timeoutMs: 15000,
            json: { id: opts.requestId ?? `msg_${randomId(12)}`, message: { author: { type: opts.author ?? "agent" }, text, context: { locale: "it-IT", time_zone: "Europe/Rome", user_available: true } } },
        });
        const body = res.json as Read;
        if (body?.conversation_id) {
            this.id = body.conversation_id;
            if (body.events) this.apply(body);
        }
        return res;
    }

    private sent = new Map<string, Record<string, unknown>>();

    // A retry with the same request ID resends exactly the same message (8.3).
    async send(text: string, opts: { requestId?: string; author?: "agent" | "human" } = {}): Promise<AgentResponse> {
        const prior = opts.requestId ? this.sent.get(opts.requestId) : undefined;
        const message: Record<string, unknown> = prior && prior.text === text ? prior : { author: { type: opts.author ?? "agent" }, text };
        if (!prior && (opts.author ?? "agent") === "agent" && this.cursor) message.as_of_cursor = this.cursor;
        if (opts.requestId) this.sent.set(opts.requestId, message);
        const res = await this.session.send("POST", `${this.endpoint}/${this.id}/messages${this.q(10)}`, { timeoutMs: 15000, json: { id: opts.requestId ?? `msg_${randomId(12)}`, message } });
        if ((res.json as Read)?.events) this.apply(res.json as Read);
        return res;
    }

    async action(name: "handoff" | "handoff/cancel" | "close"): Promise<AgentResponse> {
        return this.session.send("POST", `${this.endpoint}/${this.id}/${name}`, { json: { id: `req_${randomId(12)}` } });
    }

    // Reads until the Company has finished replying (8.7), or until `until` holds.
    async readUntil(until: (c: ConversationClient) => boolean = (c) => !c.state.working, maxReads = 10): Promise<Event[]> {
        const fresh: Event[] = [];
        for (let i = 0; i < maxReads; i++) {
            const res = await this.session.send("GET", `${this.endpoint}/${this.id}/events${this.q(5)}`, { timeoutMs: 15000 });
            if (res.status !== 200) throw new Error(`events: HTTP ${res.status}`);
            fresh.push(...this.apply(res.json as Read));
            if (!(res.json as Read).has_more && until(this)) break;
        }
        return fresh;
    }
}
