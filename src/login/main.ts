// Login server entry point: oidc-provider, the group's sign-in and consent pages, the User's
// "connected apps" page and an internal administration API (blocklist, grants).
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { loadConfig } from "../shared/config.ts";
import { createLogger } from "../shared/log.ts";
import { readSeed, type Account } from "../shared/seed.ts";
import { HttpAudit, NoopAudit, type AuditPort } from "../shared/audit.ts";
import { createProvider, mcpResource } from "./provider.ts";
import { escapeHtml, handleInteraction, readForm, type GrantRecord } from "./interactions.ts";

const log = createLogger("login");
const config = loadConfig();
const accounts = readSeed<Account[]>("accounts");
const blocked = new Set(config.clients.blocked);
const grants: GrantRecord[] = [];
const adminToken = process.env.ADMIN_TOKEN;
const audit: AuditPort = adminToken ? new HttpAudit(config.internal.services.audit, "login", adminToken) : new NoopAudit();

const gatewayClientSecret = process.env.GATEWAY_CLIENT_SECRET;
const demoPassword = process.env.DEMO_USER_PASSWORD;
if (!gatewayClientSecret || !demoPassword) throw new Error("GATEWAY_CLIENT_SECRET and DEMO_USER_PASSWORD are required");

function safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}
// Demo accounts share one generated password (scripts/init-secrets.sh).
const checkPassword = (username: string, password: string) => {
    const account = accounts.find((a) => a.username === username);
    return account && safeEqual(password, demoPassword) ? account : undefined;
};

const provider = await createProvider({
    config,
    isBlocked: (id) => blocked.has(id),
    gatewayClientSecret,
    findAccount: (id) => accounts.find((a) => a.accountId === id),
});
const resources = () => [
    config.group.defaultAudience,
    ...config.brandsResolved.filter((b) => b.interfaces.includes("mcp")).map((b) => mcpResource(b.origin)),
];

provider.on("server_error", (_ctx: unknown, err: Error) => log.error({ err: err.message }, "server_error"));
provider.on("grant.success", (ctx: { oidc: { client?: { clientId: string }; params?: { grant_type?: string } } }) =>
    audit.emit({ action: `token.${ctx.oidc.params?.grant_type ?? "grant"}`, outcome: "ok", clientId: ctx.oidc.client?.clientId }),
);
provider.on("grant.error", (ctx: { oidc?: { client?: { clientId: string } } }, err: { error?: string }) =>
    audit.emit({ action: "token.error", outcome: "denied", clientId: ctx.oidc?.client?.clientId, detail: err.error }),
);
provider.on("grant.revoked", (_ctx: unknown, grantId: string) => {
    for (const g of grants) if (g.grantId === grantId && !g.revokedAt) g.revokedAt = new Date().toISOString();
    audit.emit({ action: "grant.revoked", outcome: "ok", detail: "refresh token revocato dal Personal Agent" });
});

// The library always adds "openid" to scopes_supported; Personal Agents don't use OpenID Connect.
provider.use(async (ctx: { path: string; body: unknown }, next: () => Promise<void>) => {
    await next();
    if (ctx.path === "/.well-known/openid-configuration" && ctx.body && typeof ctx.body === "object") {
        const body = ctx.body as { scopes_supported?: string[] };
        body.scopes_supported = body.scopes_supported?.filter((s) => s in config.scopes);
    }
});

// 4.7: every sign-in request carries scope, and unknown scopes are rejected with invalid_scope.
// The library ignores unknown scopes, so they are refused before it handles the request.
function scopeProblem(scope: string | null | undefined): string | undefined {
    if (!scope) return "scope is required";
    const unknown = scope.split(" ").filter((s) => s && !(s in config.scopes));
    return unknown.length ? `unknown scope: ${unknown.join(" ")}` : undefined;
}

async function revokeGrants(accountId: string, clientId: string): Promise<number> {
    let n = 0;
    for (const g of grants.filter((x) => x.accountId === accountId && x.clientId === clientId && !x.revokedAt)) {
        await provider.AccessToken.revokeByGrantId(g.grantId);
        await provider.RefreshToken.revokeByGrantId(g.grantId);
        await provider.AuthorizationCode.revokeByGrantId(g.grantId);
        const grant = await provider.Grant.find(g.grantId);
        await grant?.destroy();
        g.revokedAt = new Date().toISOString();
        n++;
    }
    return n;
}

const page = (title: string, body: string) =>
    `<!doctype html><html lang="it"><meta charset="utf-8"><title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:2rem auto}</style><h1>${title}</h1>${body}</html>`;
const htmlHeaders = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'" };

// Account settings: the User disconnects a Personal Agent, revoking its refresh tokens (5.5).
async function accountApps(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") {
        res.writeHead(200, htmlHeaders).end(
            page("App collegate", `<form method="post"><label>Nome utente <input name="username"></label> <label>Password <input type="password" name="password"></label> <button>Mostra</button></form>`),
        );
        return;
    }
    const form = await readForm(req);
    const account = checkPassword(form.get("username") ?? "", form.get("password") ?? "");
    if (!account) {
        res.writeHead(401, htmlHeaders).end(page("App collegate", "<p>Credenziali errate</p>"));
        return;
    }
    const revoke = form.get("revoke");
    if (revoke) {
        const n = await revokeGrants(account.accountId, revoke);
        audit.emit({ action: "account.disconnect", outcome: "ok", accountId: account.accountId, clientId: revoke, detail: `${n} autorizzazioni revocate dall'utente` });
    }
    const active = grants.filter((g) => g.accountId === account.accountId && !g.revokedAt);
    const list = active.map((g) => `<li>${escapeHtml(g.clientName)} (${escapeHtml(g.clientId)}): ${escapeHtml(g.scopes.join(", "))}</li>`).join("");
    res.writeHead(200, htmlHeaders).end(page("App collegate", `${revoke ? "<p>Agente scollegato.</p>" : ""}<ul>${list || "<li>Nessuna app collegata</li>"}</ul>`));
}

const callback = provider.callback();
const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/healthz") return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    // RFC 8414 3.1 well-known URL for an issuer without a path (spec 3.2).
    if (path === "/.well-known/oauth-authorization-server") req.url = "/.well-known/openid-configuration";
    if (path.startsWith("/interaction/")) {
        handleInteraction(req, res, { provider, config, accounts, checkPassword, grants, resources, audit }).catch((e) => {
            log.error({ err: (e as Error).message }, "interaction failed");
            if (!res.headersSent) res.writeHead(500).end();
        });
        return;
    }
    if (path === "/request" && req.method === "POST") {
        // Pushed Authorization Request: read the body here, then hand it to the library, which
        // uses an already-read body (oidc-provider selective_body fallback).
        readForm(req)
            .then((form) => {
                const problem = scopeProblem(form.get("scope"));
                if (problem) {
                    audit.emit({ action: "par", outcome: "denied", clientId: form.get("client_id") ?? undefined, detail: problem });
                    res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ error: "invalid_scope", error_description: problem }));
                    return;
                }
                (req as IncomingMessage & { body?: string }).body = form.toString();
                callback(req, res);
            })
            .catch(() => !res.headersSent && res.writeHead(400).end());
        return;
    }
    if (path === "/auth" && req.method === "GET") {
        const q = new URL(req.url ?? "/", "http://x").searchParams;
        const problem = q.get("request_uri") ? undefined : scopeProblem(q.get("scope"));
        if (problem) {
            res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ error: "invalid_scope", error_description: problem }));
            return;
        }
    }
    if (path === "/account/apps") {
        accountApps(req, res).catch(() => !res.headersSent && res.writeHead(500).end());
        return;
    }
    callback(req, res);
});
server.listen(Number(process.env.PORT ?? 3000), () => log.info({ issuer: config.issuer }, "login listening"));

// Internal administration (not routed by the edge): blocklist by client_id (4.1) and grants.
function authorized(req: IncomingMessage): boolean {
    const t = req.headers["x-admin-token"];
    return !!adminToken && typeof t === "string" && safeEqual(t, adminToken);
}
createServer(async (req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/internal/blocked" && req.method === "GET") return json(200, { blocked: [...blocked] });
    if (!authorized(req)) return json(401, { error: "unauthorized" });
    if (path === "/internal/admin/block" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const { clientId, blocked: b } = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { clientId?: string; blocked?: boolean };
        if (!clientId) return json(400, { error: "invalid_request" });
        if (b === false) blocked.delete(clientId);
        else blocked.add(clientId);
        audit.emit({ action: b === false ? "admin.unblock" : "admin.block", outcome: "ok", clientId });
        return json(200, { blocked: [...blocked] });
    }
    if (path === "/internal/admin/grants" && req.method === "GET") return json(200, { grants });
    if (path === "/__reset" && req.method === "POST") {
        blocked.clear();
        for (const c of config.clients.blocked) blocked.add(c);
        for (const g of grants) if (!g.revokedAt) await revokeGrants(g.accountId, g.clientId);
        grants.length = 0;
        return json(200, { reset: "login" });
    }
    return json(404, { error: "not_found" });
}).listen(Number(process.env.INTERNAL_PORT ?? 3001), "0.0.0.0");
