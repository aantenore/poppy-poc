// Web browsing (spec section 6): the Personal Agent's browser joins a Session with a one-time code
// tied to a join cookie; the Personal Agent authorizes the code with its Session header and, if
// signed in, an access token with poppy:browser-sign-in. The website applies the cookie's scopes
// (web.unscoped is false).
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError, insufficientScope } from "../app.ts";
import { BROWSER_SESSION_PATH } from "../documents.ts";
import { contextFrom } from "../services.ts";
import type { TokenInfo } from "../tokens.ts";

const JOIN_COOKIE = "__Host-poppy_join";
const SESSION_COOKIE = "__Host-aurora_session";
const CODE_SECONDS = 60;

type Code = {
    code: string;
    joinCookie: string;
    expiresAt: number;
    authorized?: { clientId: string; sid: string; userId: string; token?: { value: string; info: TokenInfo } };
    submitted: boolean;
};
type WebSession = { clientId: string; sid: string; userId: string; token?: { value: string; info: TokenInfo }; expiresAt: number };

function rnd(prefix = ""): string {
    return `${prefix}${randomBytes(18).toString("base64url")}`;
}

function cookies(req: FastifyRequest): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of (req.headers.cookie ?? "").split(";")) {
        const i = part.indexOf("=");
        if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function webRoutes(app: FastifyInstance): void {
    const { config, brand, services, introspector, audit } = app.gatewayDeps;
    const codes = new Map<string, Code>();
    const sessions = new Map<string, WebSession>();
    app.onReset(() => {
        codes.clear();
        sessions.clear();
    });
    const sessionSeconds = config.session.sessionIdleSeconds;

    const page = (reply: FastifyReply, status: number, title: string, body: string) =>
        reply
            .code(status)
            .headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'" })
            .send(`<!doctype html><html lang="it"><meta charset="utf-8"><title>${esc(title)}</title><h1>${esc(title)}</h1>${body}</html>`);

    // Step 1: the browser loads the page; the code is tied to this browser by a cookie set in the same
    // response, which other sites can't send and other hosts can't set (__Host-, SameSite=Strict).
    app.get(BROWSER_SESSION_PATH, async (_req, reply) => {
        const code = rnd("bc_");
        const joinCookie = rnd();
        codes.set(code, { code, joinCookie, expiresAt: Date.now() + CODE_SECONDS * 1000, submitted: false });
        reply.headers({
            "cache-control": "no-store",
            "content-security-policy": "frame-ancestors 'none'",
            "cross-origin-opener-policy": "same-origin",
            "set-cookie": `${JOIN_COOKIE}=${joinCookie}; Path=/; Max-Age=${CODE_SECONDS}; Secure; HttpOnly; SameSite=Strict`,
            "content-type": "text/html; charset=utf-8",
        });
        return `<!doctype html><html lang="it"><meta charset="utf-8"><title>Collegamento</title>
<form method="post" action="${BROWSER_SESSION_PATH}"><input type="hidden" name="code" value="${code}"><button>Continua</button></form></html>`;
    });

    // Step 2: the Personal Agent authorizes the code for its Session (and account, if signed in).
    app.post(`${BROWSER_SESSION_PATH}/authorize`, async (req, reply) => {
        const p = await app.requireSession(req);
        if (p.token && !p.token.scopes.includes("poppy:browser-sign-in")) throw insufficientScope(["poppy:browser-sign-in"]);
        const codeValue = (req.body as { code?: unknown } | undefined)?.code;
        const code = typeof codeValue === "string" ? codes.get(codeValue) : undefined;
        if (!code || code.expiresAt < Date.now() || code.authorized) throw new HttpError(400, { error: "invalid_request" });
        const token = p.token ? { value: req.headers.authorization!.replace(/^Bearer\s+/i, ""), info: p.token } : undefined;
        code.authorized = { clientId: p.verified.clientId, sid: p.verified.sid, userId: p.verified.userId, token };
        audit.emit({ action: "browser.authorize", outcome: "ok", sid: p.verified.sid, clientId: p.verified.clientId, accountId: p.token?.accountId, scopes: p.token?.scopes, detail: p.token ? "join con accesso" : "join senza accesso" });
        return reply.code(204).send();
    });

    // Step 3: the browser submits the form; the Company checks the join cookie and sets the Session's.
    app.post(BROWSER_SESSION_PATH, async (req, reply) => {
        const form = req.body as { code?: string } | undefined;
        const code = form?.code ? codes.get(form.code) : undefined;
        const joinCookie = cookies(req)[JOIN_COOKIE];
        const valid = code && !code.submitted && code.authorized && code.expiresAt >= Date.now() && joinCookie === code.joinCookie;
        if (code) code.submitted = true; // used by the first submission, whatever the result
        if (!valid) {
            audit.emit({ action: "browser.join", outcome: "denied", detail: "codice o cookie non validi" });
            return page(reply, 400, "Collegamento non riuscito", "<p>Il codice non è valido o è scaduto.</p>");
        }
        const a = code!.authorized!;
        const value = rnd();
        sessions.set(value, { clientId: a.clientId, sid: a.sid, userId: a.userId, token: a.token, expiresAt: Date.now() + sessionSeconds * 1000 });
        audit.emit({ action: "browser.join", outcome: "ok", sid: a.sid, clientId: a.clientId, accountId: a.token?.info.accountId });
        reply.header("set-cookie", [
            `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${sessionSeconds}; Secure; HttpOnly; SameSite=Lax`,
            `${JOIN_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
        ]);
        return reply.redirect("/", 303);
    });

    // The cookie acts for the account only while the authorization behind it is still valid (6, 5.5).
    async function webSession(req: FastifyRequest): Promise<{ s: WebSession; account?: TokenInfo } | undefined> {
        const value = cookies(req)[SESSION_COOKIE];
        const s = value ? sessions.get(value) : undefined;
        if (!s || s.expiresAt < Date.now()) return undefined;
        // 6: the cookie MUST NOT outlive the Session.
        if (!app.gatewayDeps.sessions.isActive(s.clientId, s.sid, s.userId)) {
            sessions.delete(value!);
            return undefined;
        }
        if (!s.token) return { s };
        const info = await introspector.introspect(s.token.value);
        if (!info) {
            s.token = undefined; // signed out or disconnected: the website is signed out too
            return { s };
        }
        return { s, account: info };
    }

    app.get("/accedi", async (_req, reply) => page(reply, 200, "Accedi", "<p>Accedi al sito Aurora per vedere i tuoi ordini.</p>"));

    // "I miei ordini": the list for a signed-in join with orders:read; otherwise to the sign-in page.
    app.get("/ordini", async (req, reply) => {
        const w = await webSession(req);
        if (!w?.account) {
            audit.emit({ action: "web.orders", outcome: "denied", sid: w?.s.sid, clientId: w?.s.clientId, detail: "pagina riservata: redirect al login" });
            return reply.redirect("/accedi", 302);
        }
        if (!w.account.scopes.includes("orders:read")) {
            // 6: a visible error that names the missing scope.
            return page(reply, 403, "Permesso mancante", "<p>Per vedere gli ordini serve lo scope <code>orders:read</code>.</p>");
        }
        const call = { ...contextFrom(brand.id, undefined), sid: w.s.sid, clientId: w.s.clientId, userId: w.s.userId, accountId: w.account.accountId, scopes: w.account.scopes };
        const { orders } = await services.call<{ orders: { orderId: string; placedAt: string; status: string }[] }>("orders", "GET", "/orders", call);
        audit.emit({ action: "web.orders", outcome: "ok", sid: w.s.sid, clientId: w.s.clientId, accountId: w.account.accountId });
        return page(reply, 200, "I miei ordini", `<ul>${orders.map((o) => `<li data-order="${esc(o.orderId)}">Ordine #${esc(o.orderId)} del ${esc(o.placedAt)}: ${esc(o.status)}</li>`).join("")}</ul>`);
    });
}
