// audit: collector for structured audit events. Ingestion and reads use the admin token, not
// service tokens. Keeps the latest events in memory and streams them to the control panel (SSE).
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AuditEvent } from "../shared/audit.ts";
import { PUBLIC_ROUTE, type RouteDeps } from "./kit.ts";
import { parseBody, requireAdmin } from "./util.ts";

const MAX_EVENTS = 2000;
const HEARTBEAT_MS = 15_000;

const EventBody = z
    .object({
        at: z.string().min(1),
        component: z.string().min(1),
        action: z.string().min(1),
        outcome: z.enum(["ok", "denied", "error"]),
        sid: z.string().optional(),
        clientId: z.string().optional(),
        userId: z.string().optional(),
        accountId: z.string().optional(),
        scopes: z.array(z.string()).optional(),
        requestId: z.string().optional(),
        target: z.string().optional(),
        detail: z.string().optional(),
    })
    .strict();

export function auditRoutes(app: FastifyInstance, deps: RouteDeps): () => void {
    let events: AuditEvent[] = [];
    const listeners = new Set<(e: AuditEvent) => void>();
    const streams = new Set<() => void>(); // open SSE connections, closed on shutdown
    const reset = () => {
        events = [];
    };
    app.addHook("onClose", async () => {
        for (const end of [...streams]) end();
    });

    app.post("/events", { config: PUBLIC_ROUTE }, async (req, reply) => {
        requireAdmin(req, deps.adminToken);
        const event = parseBody(EventBody, req.body) as AuditEvent;
        events.push(event);
        if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
        for (const l of listeners) l(event);
        return reply.code(202).send({ accepted: true });
    });

    app.get("/events", { config: PUBLIC_ROUTE }, async (req) => {
        requireAdmin(req, deps.adminToken);
        const { sid, component } = req.query as { sid?: string; component?: string };
        return { events: events.filter((e) => (!sid || e.sid === sid) && (!component || e.component === component)) };
    });

    app.get("/stream", { config: PUBLIC_ROUTE }, async (req, reply) => {
        requireAdmin(req, deps.adminToken);
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        const send = (e: AuditEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
        for (const e of events) send(e);
        listeners.add(send);
        const beat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
        const close = () => {
            clearInterval(beat);
            listeners.delete(send);
            streams.delete(end);
        };
        const end = () => {
            close();
            res.end();
        };
        streams.add(end);
        req.raw.on("close", close);
    });
    return reset;
}
