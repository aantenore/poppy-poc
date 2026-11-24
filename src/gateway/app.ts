// Poppy Gateway for one brand: the single public entry point. It serves discovery documents,
// verifies the Session header (5.3) and access tokens (4.5, section 7), applies rate limits (5.6)
// and forwards to internal services with a signed internal context.
import { decodeJwt } from "jose";
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from "fastify";
import type { Logger } from "pino";
import type { AppConfig, Brand } from "../shared/config.ts";
import { SessionCheckError, type SessionVerifier, type VerifiedSession } from "../shared/session-verify.ts";
import { RateLimiter } from "../shared/rate-limit.ts";
import { SessionStore, type SessionRecord } from "./session-store.ts";
import type { TokenInfo, TokenIntrospector } from "./tokens.ts";
import type { ServicesPort } from "./services.ts";
import { discoveryRoutes } from "./routes/discovery.ts";
import { apiRoutes } from "./routes/api.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { tasksRoutes } from "./routes/tasks.ts";
import { accountRoutes } from "./routes/account.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { webRoutes } from "./routes/web.ts";
import { NoopAudit, type AuditPort } from "../shared/audit.ts";

export type FeedbackReport = { at: string; task: string; description: string; clientId?: string; sid?: string };

export type GatewayDeps = {
    config: AppConfig;
    brand: Brand;
    verifier: SessionVerifier;
    introspector: TokenIntrospector;
    sessions: SessionStore;
    services: ServicesPort;
    isBlocked: (clientId: string) => boolean | Promise<boolean>;
    feedback?: FeedbackReport[];
    audit: AuditPort;
    logger?: Logger;
};

export type PoppyContext = {
    verified: VerifiedSession;
    session: SessionRecord;
    token: TokenInfo | undefined;
};

declare module "fastify" {
    interface FastifyRequest {
        poppy?: PoppyContext;
    }
    interface FastifyInstance {
        requireSession: (req: FastifyRequest, opts?: SessionOptions) => Promise<PoppyContext>;
        gatewayDeps: GatewayDeps;
        resetAll: () => void;
        onReset: (fn: () => void) => void;
    }
}

export type SessionOptions = {
    // The audience an access token must have here: the default audience, or a service's own
    // resource (4.5 "Tokens for one service").
    tokenAudience?: string;
    // Extra challenge parameters, such as resource_metadata at an MCP server (section 7).
    challengeParams?: Record<string, string>;
};

export class HttpError extends Error {
    readonly status: number;
    readonly body: Record<string, unknown> | undefined;
    readonly headers: Record<string, string>;
    constructor(status: number, body: Record<string, unknown> | undefined, headers: Record<string, string> = {}) {
        super(String(body?.error ?? status));
        this.status = status;
        this.body = body;
        this.headers = headers;
    }
}

function challenge(params: Record<string, string>): string {
    const parts = Object.entries(params).map(([k, v]) => `${k}="${v.replace(/["\\]/g, "")}"`);
    return parts.length ? `Bearer ${parts.join(", ")}` : "Bearer";
}

// Section 7: access token errors are in WWW-Authenticate.
export function invalidToken(extra: Record<string, string> = {}): HttpError {
    return new HttpError(401, { error: "invalid_token" }, { "www-authenticate": challenge({ error: "invalid_token", ...extra }) });
}
// A signed-out request that needs the account: 401 with the scopes and no error code.
export function accountRequired(scopes: string[], extra: Record<string, string> = {}): HttpError {
    return new HttpError(401, { error: "unauthorized" }, { "www-authenticate": challenge({ scope: scopes.join(" "), ...extra }) });
}
export function insufficientScope(scopes: string[], extra: Record<string, string> = {}): HttpError {
    return new HttpError(403, { error: "insufficient_scope" }, {
        "www-authenticate": challenge({ error: "insufficient_scope", scope: scopes.join(" "), ...extra }),
    });
}

export function bearerToken(req: FastifyRequest, extra: Record<string, string> = {}): string | undefined {
    const h = req.headers.authorization;
    if (!h) return undefined;
    const m = h.match(/^Bearer\s+([A-Za-z0-9\-._~+/]+=*)$/i);
    if (!m) throw invalidToken(extra);
    return m[1];
}

export function header(req: FastifyRequest, name: string): string | undefined {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
}

export function buildGateway(deps: GatewayDeps): FastifyInstance {
    const { config, brand } = deps;
    const app = Fastify({ trustProxy: true, loggerInstance: deps.logger as FastifyBaseLogger | undefined });
    const requestLimiter = new RateLimiter(config.rateLimit.windowSeconds, config.rateLimit.maxRequestsPerClient);
    const sessionLimiter = new RateLimiter(config.rateLimit.windowSeconds, config.rateLimit.maxNewSessionsPerClient);
    app.decorate("gatewayDeps", deps);
    const audit = deps.audit ?? new NoopAudit();
    const resetters: (() => void)[] = [];
    app.decorate("onReset", (fn: () => void) => void resetters.push(fn));
    app.decorate("resetAll", () => resetters.forEach((fn) => fn()));

    app.setErrorHandler((err, _req, reply) => {
        if (err instanceof HttpError) {
            reply.code(err.status).headers({ ...err.headers, "cache-control": "no-store" });
            return err.body === undefined ? reply.send() : reply.send(err.body);
        }
        const status = (err as { statusCode?: number }).statusCode;
        if (status && status >= 400 && status < 500) return reply.code(status).send({ error: "invalid_request" });
        app.log.error({ err: (err as Error).message }, "unhandled error");
        return reply.code(500).send({ error: "server_error" });
    });

    // Verifies the Session header and any access token, used by every endpoint that relies on
    // Session claims (5.3).
    async function requireSession(req: FastifyRequest, opts: SessionOptions = {}): Promise<PoppyContext> {
        const extra = opts.challengeParams ?? {};
        // 5.6: tokens are taken only from the Authorization header, never from the URL.
        const accessToken = bearerToken(req, extra);
        const publicUrl = `${brand.origin}${req.url}`; // htu from the configured origin, not Host
        let verified: VerifiedSession;
        try {
            verified = await deps.verifier.verify({
                method: req.method,
                publicUrl,
                sessionHeader: header(req, "poppy-session"),
                versionHeader: header(req, "poppy-version"),
                extensionsHeader: header(req, "poppy-extensions"),
                accessToken,
            });
        } catch (e) {
            if (e instanceof SessionCheckError) {
                req.log.info({ reason: e.message, error: e.error }, "session check failed");
                audit.emit({ action: "session.rejected", outcome: "denied", requestId: unverifiedJti(header(req, "poppy-session")), detail: `${e.error}: ${e.message}` });
                throw new HttpError(400, { error: e.error });
            }
            throw e;
        }
        const wait = requestLimiter.hit(verified.clientId);
        if (wait > 0) throw new HttpError(429, { error: "rate_limited" }, { "retry-after": String(wait) });

        let token: TokenInfo | undefined;
        if (accessToken) {
            token = await deps.introspector.introspect(accessToken);
            const audience = opts.tokenAudience ?? config.group.defaultAudience;
            if (!token || !token.audience.includes(audience)) {
                audit.emit({ action: "token.rejected", outcome: "denied", sid: verified.sid, clientId: verified.clientId, requestId: verified.jti, detail: "access token non valido, scaduto o revocato" });
                throw invalidToken(extra);
            }
            // 5.3 step 3: the token was issued to the same client_id as iss.
            if (token.clientId !== verified.clientId) throw new HttpError(400, { error: "invalid_session" });
        }

        const found = deps.sessions.lookupOrStart(verified.clientId, verified.sid, verified.userId, verified.agentId);
        if (found.kind === "ended") throw new HttpError(400, { error: "session_ended" });
        if (found.kind === "mismatch") throw new HttpError(400, { error: "invalid_session" });
        if (found.created) {
            const w = sessionLimiter.hit(verified.clientId);
            if (w > 0) {
                deps.sessions.end(verified.clientId, verified.sid, verified.userId);
                throw new HttpError(429, { error: "rate_limited" }, { "retry-after": String(w) });
            }
        }
        if (token) found.session.accountId = token.accountId;
        audit.emit({
            action: found.created ? "session.started" : "session.verified",
            outcome: "ok",
            sid: verified.sid,
            clientId: verified.clientId,
            userId: verified.userId,
            accountId: token?.accountId,
            scopes: token?.scopes,
            detail: `${req.method} ${req.url.split("?")[0]}`,
        });
        const ctx = { verified, session: found.session, token };
        req.poppy = ctx;
        return ctx;
    }
    app.decorate("requireSession", requireSession);

    // Responses about the User's account are never stored by shared caches (guides, "Transport").
    app.addHook("onSend", async (req, reply, payload) => {
        if (req.poppy?.token && !reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
        return payload;
    });

    app.get("/healthz", async () => "ok");
    discoveryRoutes(app);
    if (brand.interfaces.includes("openapi")) {
        apiRoutes(app);
        accountRoutes(app);
    }
    if (brand.interfaces.includes("mcp")) mcpRoutes(app);
    if (brand.interfaces.includes("tasks")) tasksRoutes(app);
    if (brand.interfaces.includes("conversations")) conversationRoutes(app);
    if (brand.interfaces.includes("web")) {
        app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) =>
            done(null, Object.fromEntries(new URLSearchParams(body as string))),
        );
        webRoutes(app);
    }
    return app;
}

// Labels a rejected request in the audit trail so it can be matched to the caller's own record.
// The value is not trusted for anything else: the JWT failed verification.
function unverifiedJti(jwt: string | undefined): string | undefined {
    try {
        const jti = jwt ? decodeJwt(jwt).jti : undefined;
        return typeof jti === "string" ? jti.slice(0, 128) : undefined;
    } catch {
        return undefined;
    }
}
