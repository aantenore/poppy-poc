// Control API and live stream for the panel (local only). Each panel window has its own demo run
// (runs.ts), named by the client id it sends; its stream merges what that run's Personal Agent does
// (its calls, its chat) with what the Company records about those calls (audit events).
import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance } from "fastify";
import { hostWithPort, type AppConfig } from "../shared/config.ts";
import type { Environment } from "./environment.ts";
import type { AuditPort } from "../shared/audit.ts";
import { ChatService } from "./chat/service.ts";
import { RunLimitError, RunRegistry, type StreamItem } from "./chat/runs.ts";
import { shopImage } from "./chat/cards.ts";
import type { AuditEvent } from "../shared/audit.ts";

// A window's client id: from its header (API calls) or the query (the stream). Without one (scripts,
// tests), the shared "default" run.
const CLIENT = /^[a-z0-9]{1,32}$/;
const clientOf = (req: { headers: Record<string, unknown>; query: unknown }): string => {
    const v = req.headers["x-panel-client"] ?? (req.query as { client?: unknown } | undefined)?.client;
    return typeof v === "string" && CLIENT.test(v) ? v : "default";
};

const PANEL_DIR = new URL("../panel/", import.meta.url);
const STATIC: Record<string, string> = {
    "index.html": "text/html; charset=utf-8",
    "panel.js": "text/javascript; charset=utf-8",
    "panel.css": "text/css; charset=utf-8",
    "sequence.js": "text/javascript; charset=utf-8",
    "sequence-core.js": "text/javascript; charset=utf-8",
    "sequence-script.json": "application/json; charset=utf-8",
    "detail.js": "text/javascript; charset=utf-8",
    "detail-core.js": "text/javascript; charset=utf-8",
    "explanations.json": "application/json; charset=utf-8",
    "chat.js": "text/javascript; charset=utf-8",
    "cast-icons.js": "text/javascript; charset=utf-8",
    "tooltip.js": "text/javascript; charset=utf-8",
    "glossary.json": "application/json; charset=utf-8",
};

export function buildControl(opts: { config: AppConfig; env: Environment; adminToken: string; chatAudit: AuditPort; anthropicApiKey: string | undefined; anthropicWorkspaceId?: string }): FastifyInstance {
    const { config, env, adminToken } = opts;
    const app = Fastify();
    const runs = new RunRegistry({
        limits: config.chat.runs,
        create: (emit, onSend) => new ChatService({ config, env, audit: opts.chatAudit, emit, onSend, apiKey: opts.anthropicApiKey, workspaceId: opts.anthropicWorkspaceId }),
    });
    const sweep = setInterval(() => runs.sweep(), (config.chat.runs.idleSeconds * 1000) / 4);
    sweep.unref();
    app.addHook("onClose", async () => clearInterval(sweep));
    app.setErrorHandler((err, _req, reply) => {
        if (err instanceof RunLimitError) return reply.code(503).send({ error: err.message });
        return reply.send(err);
    });

    // Relays the audit collector's stream to the panel.
    async function followAudit(): Promise<void> {
        for (;;) {
            try {
                const res = await fetch(`${config.internal.services.audit}/stream`, { headers: { "x-admin-token": adminToken } });
                const reader = res.body!.getReader();
                const decoder = new TextDecoder();
                let buf = "";
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    let i: number;
                    while ((i = buf.indexOf("\n\n")) >= 0) {
                        const chunk = buf.slice(0, i);
                        buf = buf.slice(i + 2);
                        const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
                        if (data) runs.route(JSON.parse(data) as AuditEvent);
                    }
                }
            } catch {
                // collector restarting: try again
            }
            await new Promise((r) => setTimeout(r, 1000));
        }
    }
    void followAudit();

    app.get("/", async (_req, reply) => reply.redirect("/index.html"));
    app.get("/:file", async (req, reply) => {
        const file = (req.params as { file: string }).file;
        const type = STATIC[file];
        if (!type) return reply.code(404).send();
        return reply.type(type).header("cache-control", "no-store").send(await readFile(new URL(file, PANEL_DIR)));
    });

    app.get("/api/config", async () => ({
        brands: config.brandsResolved.map((b) => ({ id: b.id, name: b.name, domain: b.domain })),
        issuer: config.issuer,
        // The Personal Agents' hosts, so the panel can tell which URLs are the agent's own.
        agents: config.agents.map((a) => hostWithPort(a.host, config.edgePort)),
        scopes: Object.keys(config.scopes),
        scopeHints: Object.fromEntries(Object.entries(config.scopes).map(([k, v]) => [k, v.hints?.changes])),
        services: Object.keys(config.internal.services).filter((s) => s !== "login-admin" && s !== "audit"),
    }));
    // Everything back to the seed (make reset): shop data, every run.
    app.post("/api/reset", async () => {
        await env.reset();
        runs.resetAll();
        return { reset: true };
    });
    // Product photos in the chat's cards, fetched from the shop by the agent: only an https URL on
    // a shop's own origin under /images/ (cards.ts), only an image back, at most 2 MB. The panel
    // needs no trust in the shop's certificate, and this is not a way to fetch anything else.
    app.get("/shop-image", async (req, reply) => {
        const src = (req.query as { src?: string }).src;
        const url = config.brandsResolved.map((b) => shopImage(src, b.origin)).find(Boolean);
        if (!url) return reply.code(404).send();
        const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
        const type = res?.headers.get("content-type") ?? "";
        if (!res?.ok || !/^image\/(jpeg|png|webp)$/.test(type)) return reply.code(404).send();
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > 2_000_000) return reply.code(404).send();
        return reply.header("cache-control", "max-age=3600").header("x-content-type-options", "nosniff").type(type).send(body);
    });

    // Chat with the Personal Agent (local panel only).
    app.get("/api/chat", async (req) => runs.chat(clientOf(req)).info());
    app.post("/api/chat/settings", async (req, reply) => {
        const c = ((req.body ?? {}) as { catalogChannel?: unknown }).catalogChannel;
        if (c !== "openapi" && c !== "mcp") return reply.code(400).send({ error: "catalogChannel: openapi or mcp" });
        return runs.chat(clientOf(req)).setCatalogChannel(c);
    });
    app.post("/api/chat/restart", async (req, reply) => {
        const b = (req.body ?? {}) as { brain?: "anthropic" | "rules" };
        try {
            return await runs.restart(clientOf(req), { brain: b.brain === "anthropic" || b.brain === "rules" ? b.brain : undefined });
        } catch (e) {
            if (e instanceof RunLimitError) throw e;
            return reply.code(400).send({ error: (e as Error).message });
        }
    });
    app.post("/api/chat/message", async (req, reply) => {
        const text = ((req.body ?? {}) as { text?: unknown }).text;
        if (typeof text !== "string" || !text.trim() || text.length > 2000) return reply.code(400).send({ error: "text missing or too long" });
        return runs.chat(clientOf(req)).message(text.trim());
    });
    app.post("/api/chat/resolve", async (req, reply) => {
        const b = (req.body ?? {}) as { pauseId?: unknown; approve?: unknown; scopes?: unknown };
        if (typeof b.pauseId !== "string" || typeof b.approve !== "boolean") return reply.code(400).send({ error: "invalid request" });
        const scopes = Array.isArray(b.scopes) ? b.scopes.filter((s): s is string => typeof s === "string") : undefined;
        return runs.chat(clientOf(req)).resolve(b.pauseId, b.approve, scopes);
    });


    // A window's live stream: only its own run.
    app.get("/api/stream", (req, reply) => {
        const send = (item: StreamItem) => res.write(`data: ${JSON.stringify(item)}\n\n`);
        const close = runs.open(clientOf(req), send);
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const beat = setInterval(() => res.write(": ping\n\n"), 15000);
        req.raw.on("close", () => {
            clearInterval(beat);
            close();
        });
    });
    return app;
}
