// Common shell for internal services: service token verification on every route, health and reset.
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from "fastify";
import type { Logger } from "pino";
import type { AppConfig } from "../shared/config.ts";
import type { AuditPort } from "../shared/audit.ts";
import { InternalAuthError, InternalTokenVerifier, type InternalContext } from "../shared/internal-auth.ts";

declare module "fastify" {
    interface FastifyRequest {
        internal: InternalContext;
    }
}

// Everything a route factory needs from the entry point. A factory returns its reset function.
export type RouteDeps = { config: AppConfig; audit: AuditPort; adminToken: string | undefined };
export type RouteFactory = (app: FastifyInstance, deps: RouteDeps) => () => void;

// Route option for endpoints that skip service-token verification (admin or ingestion endpoints
// that do their own check): `app.get(path, { config: PUBLIC_ROUTE }, handler)`.
export const PUBLIC_ROUTE = { public: true };

function isPublic(req: FastifyRequest): boolean {
    return (req.routeOptions?.config as { public?: boolean } | undefined)?.public === true;
}

export type ServiceOptions = {
    name: string;
    gatewayJwks: Record<string, string>;
    adminToken: string | undefined;
    logger?: Logger;
    verifier?: { verify(authorization: string | undefined): Promise<InternalContext> };
    reset: () => void;
    audit?: AuditPort; // when set, one audit event is emitted per handled request
    authenticate?: boolean; // false: no route verifies a service token (audit collector)
};

export function buildService(opts: ServiceOptions): FastifyInstance {
    const app = Fastify({ loggerInstance: opts.logger as FastifyBaseLogger | undefined });
    const verifier = opts.verifier ?? new InternalTokenVerifier(opts.name, opts.gatewayJwks);
    const authenticate = opts.authenticate ?? true;
    app.decorateRequest("internal", undefined as unknown as InternalContext);

    const isSystem = (req: FastifyRequest) => req.url === "/healthz" || req.url === "/__reset";

    app.addHook("onRequest", async (req: FastifyRequest) => {
        if (!authenticate || isSystem(req) || isPublic(req)) return;
        req.internal = await verifier.verify(req.headers.authorization);
    });

    // Error code of the failed request, kept for the audit event.
    const failures = new WeakMap<FastifyRequest, string>();
    app.addHook("onError", async (req, _reply, err) => {
        failures.set(req, (err as { code?: string }).code ?? err.message);
    });
    app.addHook("onResponse", async (req, reply) => {
        if (!opts.audit || !authenticate || isSystem(req) || isPublic(req)) return;
        const ctx = req.internal as InternalContext | undefined;
        const status = reply.statusCode;
        const outcome = status === 401 || status === 403 ? "denied" : status >= 400 ? "error" : "ok";
        opts.audit.emit({
            action: `${req.method} ${req.routeOptions?.url ?? req.url.split("?")[0]}`,
            outcome,
            sid: ctx?.sid,
            clientId: ctx?.clientId,
            userId: ctx?.userId,
            accountId: ctx?.accountId,
            scopes: ctx?.scopes,
            requestId: ctx?.requestId,
            detail: failures.get(req) ?? `status ${status}`,
        });
    });

    app.setErrorHandler((err, _req, reply) => {
        if (err instanceof InternalAuthError) {
            reply.code(err.status).send({ error: err.code, error_description: err.message });
            return;
        }
        const status = (err as { statusCode?: number }).statusCode;
        if (status && status < 500) {
            reply.code(status).send({ error: (err as { code?: string }).code ?? "invalid_request", error_description: err instanceof Error ? err.message : undefined });
            return;
        }
        app.log.error({ err: (err as Error).message }, "unhandled error");
        reply.code(500).send({ error: "server_error" });
    });

    app.get("/healthz", async () => "ok");
    app.post("/__reset", async (req, reply) => {
        if (!opts.adminToken || req.headers["x-admin-token"] !== opts.adminToken) return reply.code(401).send({ error: "unauthorized" });
        opts.reset();
        return { reset: opts.name };
    });
    return app;
}

export class ServiceError extends Error {
    readonly statusCode: number;
    readonly code: string;
    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}
