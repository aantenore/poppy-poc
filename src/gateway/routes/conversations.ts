// Personal Agent Protocol conversations (spec section 8): requests (8.2, 8.3), events (8.5), state
// (8.7), handoff to a person (8.9), Direct Conversations (8.10), sign-in (8.11), closing (8.12),
// errors (8.13). Streaming (8.6) isn't offered: reads always return JSON.
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { accountRequired, HttpError, type PoppyContext } from "../app.ts";
import { CONVERSATIONS_PATH } from "../documents.ts";
import { contextFrom } from "../services.ts";
import { ReturnOrchestrator } from "../orchestrator.ts";
import { RuleBasedAgent, type CompanyAgent } from "../conversations/agent.ts";
import { companyMessageId, ConversationStore, ID_RE, readState, type Conversation, type Message } from "../conversations/store.ts";

const MAX_WAIT_SECONDS = 30;
const PAGE = 100;

const err = (status: number, error: string, extra: Record<string, unknown> = {}) => new HttpError(status, { error, ...extra });

export function conversationRoutes(app: FastifyInstance): void {
    const { config, brand, services, audit } = app.gatewayDeps;
    const store = new ConversationStore();
    const agent: CompanyAgent = new RuleBasedAgent(store, services, new ReturnOrchestrator(services, config, audit, brand.origin), audit);
    const timers = new Map<string, NodeJS.Timeout>();
    app.onReset(() => {
        for (const t of timers.values()) clearTimeout(t);
        timers.clear();
        store.clear();
    });

    // ---- helpers -------------------------------------------------------------------------------

    function ownerKey(p: PoppyContext): string {
        return `${p.verified.clientId}\n${p.verified.userId}`;
    }

    // 8.2: a conversation belongs to the client_id and User ID that started it, and to the account
    // once it uses one. Any mismatch looks like an unknown conversation.
    function owned(id: string, p: PoppyContext): Conversation {
        const c = store.conversations.get(id);
        if (!c || c.owner.clientId !== p.verified.clientId || c.owner.userId !== p.verified.userId) throw err(404, "conversation_not_found");
        if (c.accountId) {
            if (!p.token) throw accountRequired(["orders:read"]); // 8.11: a challenge, as at an API
            if (p.token.accountId !== c.accountId) throw err(404, "conversation_not_found");
        } else if (p.token) {
            c.accountId = p.token.accountId; // the conversation now uses this account
        }
        return c;
    }

    function parseWait(req: FastifyRequest): number {
        const w = (req.query as { wait?: string }).wait;
        if (w === undefined) return 0;
        if (!/^\d+$/.test(w)) throw err(400, "invalid_request", { error_description: "wait must be a whole number of seconds" });
        return Math.min(Number(w), MAX_WAIT_SECONDS);
    }

    function cursorOf(req: FastifyRequest): string | undefined {
        const last = req.headers["last-event-id"]; // 8.6: Last-Event-ID wins over cursor
        return (typeof last === "string" && last) || (req.query as { cursor?: string }).cursor || undefined;
    }

    // 8.5: events after the cursor, holding up to `wait` seconds for new events or for working to end.
    async function read(c: Conversation, cursor: string | undefined, wait: number) {
        let start = 0;
        if (cursor !== undefined) {
            const i = c.events.findIndex((e) => e.id === cursor);
            if (i < 0) throw err(400, "invalid_cursor");
            start = i + 1;
        }
        if (wait > 0 && c.events.length <= start) {
            const wasWorking = readState(c).working;
            await new Promise<void>((resolve) => {
                const timer = setTimeout(done, wait * 1000);
                function done() {
                    clearTimeout(timer);
                    c.emitter.off("change", check);
                    resolve();
                }
                function check() {
                    if (c.events.length > start || (wasWorking && !readState(c).working)) done();
                }
                c.emitter.on("change", check);
            });
        }
        const events = c.events.slice(start, start + PAGE);
        return {
            conversation_id: c.id,
            events,
            cursor: events.length ? events[events.length - 1].id : (cursor ?? null),
            has_more: c.events.length > start + PAGE,
            ...readState(c),
        };
    }

    function validId(v: unknown): v is string {
        return typeof v === "string" && ID_RE.test(v);
    }

    function validMessage(m: unknown): m is Message {
        if (!m || typeof m !== "object") return false;
        const msg = m as Record<string, unknown>;
        const author = msg.author as Record<string, unknown> | undefined;
        if (!author || typeof author.type !== "string") return false;
        if (msg.text !== undefined && typeof msg.text !== "string") return false;
        for (const k of ["data", "context", "extensions"]) if (msg[k] !== undefined && (typeof msg[k] !== "object" || msg[k] === null || Array.isArray(msg[k]))) return false;
        return ["text", "data", "context", "extensions"].some((k) => msg[k] !== undefined);
    }

    // Records the Personal Agent's message as sent; the Company sets role and the ID (8.4).
    function recordMessage(c: Conversation, requestId: string, m: Message): Message {
        const authorType = m.author.type === "human" ? "human" : "agent";
        const message: Message = { id: requestId, role: "user", author: { type: authorType } };
        for (const k of ["text", "data", "context", "extensions"] as const) if (m[k] !== undefined) (message as Record<string, unknown>)[k] = m[k];
        if (authorType === "agent" && typeof m.as_of_cursor === "string") message.as_of_cursor = m.as_of_cursor;
        if (m.context) for (const [k, v] of Object.entries(m.context)) if (v === null) delete c.context[k]; else c.context[k] = v;
        store.add(c, { type: "message", message });
        return message;
    }

    // Requests are acted on in the order accepted (8.3); working covers them until done (8.7).
    function enqueue(c: Conversation, task: () => Promise<void>): void {
        store.setWorking(c, +1);
        c.queue = c.queue
            .then(async () => {
                if (!c.closed) await task();
            })
            .catch((e) => app.log.error({ err: (e as Error).message }, "conversation task failed"))
            .finally(() => store.setWorking(c, -1));
    }

    function replyTo(c: Conversation, message: Message, requestId: string, p: PoppyContext): void {
        const call = contextFrom(brand.id, p);
        enqueue(c, async () => {
            if (c.responder === "human" && c.handoffId) {
                if (!message.text) return;
                const { reply } = await services.call<{ reply: Message }>("contact-center", "POST", `/handoffs/${c.handoffId}/messages`, call, { text: message.text });
                store.add(c, { type: "message", message: { id: companyMessageId(c), role: "company", author: { type: "human", id: c.operator?.id, name: c.operator?.name }, text: reply.text } });
                return;
            }
            await agent.reply(c, message, { call, requestId });
        });
    }

    function startHandoff(c: Conversation, p: PoppyContext): void {
        const call = contextFrom(brand.id, p);
        enqueue(c, async () => {
            if (c.handoff === "pending" || c.responder === "human") return; // 8.9: changes nothing
            store.setState(c, { handoff: "pending" });
            const res = await services.call<{ available?: boolean; reason?: string; handoffId?: string; operator?: { id: string; name: string }; joinAfterMs?: number }>(
                "contact-center", "POST", "/handoffs", call, { conversationId: c.id },
            );
            if (res.available === false || !res.handoffId) {
                store.setState(c, { handoff: "none" });
                store.add(c, { type: "message", message: { id: companyMessageId(c), role: "company", author: { type: "agent", id: "aut_aurora_assistant", name: "Assistente Aurora" }, text: `Nessun operatore è disponibile adesso${res.reason ? `: ${res.reason}` : ""}. Continuo ad aiutarti io.` } });
                return;
            }
            c.handoffId = res.handoffId;
            c.operator = { type: "human", id: res.operator!.id, name: res.operator!.name };
            const t = setTimeout(() => {
                timers.delete(c.id);
                if (c.closed || c.handoff !== "pending") return;
                store.setState(c, { handoff: "none", responder: "human" }); // a person joined
                store.add(c, { type: "message", message: { id: companyMessageId(c), role: "company", author: { type: "human", id: c.operator!.id, name: c.operator!.name }, text: `Ciao, sono ${c.operator!.name} del servizio clienti Aurora. Ho letto la conversazione: come posso aiutarti?` } });
                audit.emit({ action: "conversation.handoff.joined", outcome: "ok", sid: p.verified.sid, clientId: p.verified.clientId, requestId: p.verified.jti, target: "contact-center", detail: `operatore ${c.operator!.name}` });
            }, res.joinAfterMs ?? 0);
            timers.set(c.id, t);
        });
    }

    function close(c: Conversation): void {
        if (c.closed) return;
        const t = timers.get(c.id);
        if (t) clearTimeout(t);
        timers.delete(c.id);
        store.setState(c, { closed: true, handoff: "none" });
        c.emitter.emit("change");
        if (c.directId) {
            const d = store.conversations.get(c.directId);
            if (d) close(d);
        }
        if (c.parentId) {
            const parent = store.conversations.get(c.parentId);
            if (parent && parent.directId === c.id) {
                parent.directId = undefined;
                store.add(parent, { type: "direct_closed", conversation_id: c.id });
            }
        }
    }

    // 8.3: same ID, path and body returns the original response; otherwise request_id_conflict.
    function idempotent(p: PoppyContext, req: FastifyRequest): { key: string; fingerprint: string; path: string; prior?: { status: number; conversationId: string } } {
        const body = req.body as { id?: unknown };
        if (!validId(body?.id)) throw err(400, "invalid_request", { error_description: "request id missing or malformed" });
        const path = req.url.split("?")[0];
        const key = `${ownerKey(p)}\n${body.id}`;
        const fingerprint = createHash("sha256").update(JSON.stringify(body)).digest("base64url");
        const prior = store.requests.get(key);
        if (prior && (prior.path !== path || prior.fingerprint !== fingerprint)) throw err(409, "request_id_conflict");
        return { key, fingerprint, path, prior };
    }

    async function respond(reply: FastifyReply, req: FastifyRequest, c: Conversation, status: number) {
        reply.code(status).header("cache-control", "no-store");
        const wait = (req.query as { wait?: string }).wait;
        if (wait === undefined) return { conversation_id: c.id };
        return read(c, cursorOf(req), parseWait(req));
    }

    function mutable(c: Conversation): void {
        if (c.closed) throw err(409, "conversation_closed");
        if (c.directId) throw err(409, "direct_conversation_open", { conversation_id: c.directId });
    }

    // ---- routes --------------------------------------------------------------------------------

    app.post(CONVERSATIONS_PATH, async (req, reply) => {
        const p = await app.requireSession(req);
        parseWait(req);
        const { key, fingerprint, path, prior } = idempotent(p, req);
        const body = req.body as { id: string; message?: unknown; parent_conversation_id?: unknown; user_requested_event_id?: unknown };
        if (prior) return respond(reply, req, owned(prior.conversationId, p), prior.status);

        const parentId = body.parent_conversation_id;
        const eventId = body.user_requested_event_id;
        if (parentId !== undefined && !validId(parentId)) throw err(400, "invalid_request");
        if (eventId !== undefined && (parentId === undefined || !validId(eventId))) throw err(400, "invalid_request");
        if (body.message === undefined ? !(parentId && eventId) : !validMessage(body.message)) throw err(400, "invalid_request", { error_description: "message missing or without content" });

        let c: Conversation;
        if (parentId) {
            const parent = owned(parentId, p);
            const acceptKey = eventId ? `${parent.id}\n${eventId}` : undefined;
            const accepted = acceptKey ? store.acceptances.get(acceptKey) : undefined;
            if (accepted) {
                c = owned(accepted, p); // 8.10: same parent and event return the same Direct Conversation
                store.requests.set(key, { path, fingerprint, status: 201, conversationId: c.id });
                return respond(reply, req, c, 201);
            }
            if (parent.closed) throw err(409, "conversation_closed");
            if (parent.parentId) throw err(400, "invalid_request", { error_description: "a Direct Conversation can't be a parent" });
            if (parent.directId) throw err(409, "direct_conversation_open", { conversation_id: parent.directId });
            if (eventId && !parent.events.some((e) => e.id === eventId && e.type === "user_requested")) throw err(400, "invalid_request");
            c = store.create({ clientId: p.verified.clientId, userId: p.verified.userId }, p.verified.protocolVersion, parent.id);
            c.accountId = parent.accountId ?? p.token?.accountId;
            parent.directId = c.id;
            if (acceptKey) store.acceptances.set(acceptKey, c.id);
            store.add(parent, { type: "direct_opened", conversation_id: c.id });
            if (body.message === undefined) {
                // The Company speaks first.
                store.add(c, { type: "message", message: { id: companyMessageId(c), role: "company", author: { type: "agent", id: "aut_aurora_assistant", name: "Assistente Aurora" }, text: "Ciao, sono l'assistente Aurora. Ho il contesto della conversazione precedente: dimmi pure." } });
            }
        } else {
            c = store.create({ clientId: p.verified.clientId, userId: p.verified.userId }, p.verified.protocolVersion);
            if (p.token) c.accountId = p.token.accountId;
        }
        store.requests.set(key, { path, fingerprint, status: 201, conversationId: c.id });
        if (body.message !== undefined) {
            const m = recordMessage(c, body.id, body.message as Message);
            replyTo(c, m, body.id, p);
        }
        audit.emit({ action: "conversation.start", outcome: "ok", sid: p.verified.sid, clientId: p.verified.clientId, userId: p.verified.userId, accountId: p.token?.accountId, detail: c.parentId ? "Direct Conversation" : undefined });
        return respond(reply, req, c, 201);
    });

    app.post(`${CONVERSATIONS_PATH}/:id/messages`, async (req, reply) => {
        const p = await app.requireSession(req);
        parseWait(req);
        const c = owned((req.params as { id: string }).id, p);
        const { key, fingerprint, path, prior } = idempotent(p, req);
        if (prior) return respond(reply, req, c, prior.status);
        const body = req.body as { id: string; message?: unknown };
        if (!validMessage(body.message)) throw err(400, "invalid_request", { error_description: "message missing or without content" });
        mutable(c);
        store.requests.set(key, { path, fingerprint, status: 202, conversationId: c.id });
        const m = recordMessage(c, body.id, body.message);
        replyTo(c, m, body.id, p);
        return respond(reply, req, c, 202);
    });

    app.get(`${CONVERSATIONS_PATH}/:id/events`, async (req, reply) => {
        const p = await app.requireSession(req);
        const wait = parseWait(req);
        const c = owned((req.params as { id: string }).id, p);
        reply.header("cache-control", "no-store");
        return read(c, cursorOf(req), wait);
    });

    for (const action of ["handoff", "handoff/cancel", "close"] as const) {
        app.post(`${CONVERSATIONS_PATH}/:id/${action}`, async (req, reply) => {
            const p = await app.requireSession(req);
            parseWait(req);
            const c = owned((req.params as { id: string }).id, p);
            const { key, fingerprint, path, prior } = idempotent(p, req);
            if (prior) return respond(reply, req, c, prior.status);
            if (action === "close") {
                // 8.12: closing a closed conversation changes nothing; a close doesn't wait its turn.
                store.requests.set(key, { path, fingerprint, status: 202, conversationId: c.id });
                close(c);
                audit.emit({ action: "conversation.close", outcome: "ok", sid: p.verified.sid, clientId: p.verified.clientId });
                return respond(reply, req, c, 202);
            }
            mutable(c);
            store.requests.set(key, { path, fingerprint, status: 202, conversationId: c.id });
            if (action === "handoff") {
                audit.emit({ action: "conversation.handoff.requested", outcome: "ok", sid: p.verified.sid, clientId: p.verified.clientId, target: "contact-center" });
                startHandoff(c, p);
            } else {
                enqueue(c, async () => {
                    if (c.handoff !== "pending") return;
                    const t = timers.get(c.id);
                    if (t) clearTimeout(t);
                    timers.delete(c.id);
                    store.setState(c, { handoff: "none" });
                });
            }
            return respond(reply, req, c, 202);
        });
    }

    // The Company asks to talk with the User directly (8.10). Exposed to the demo's operators.
    app.decorate("requestUser", (conversationId: string, reason: string) => {
        const c = store.conversations.get(conversationId);
        if (!c || c.closed) return undefined;
        return store.add(c, { type: "user_requested", reason }).id;
    });
}

declare module "fastify" {
    interface FastifyInstance {
        requestUser: (conversationId: string, reason: string) => string | undefined;
    }
}
