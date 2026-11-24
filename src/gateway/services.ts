// Port to the internal services. The gateway calls them with a signed internal context
// (src/shared/internal-auth.ts), never with the Personal Agent's Session JWT or access token.
import { randomUUID } from "node:crypto";
import type { InternalContext, InternalTokenSigner } from "../shared/internal-auth.ts";
import { NoopAudit, type AuditPort } from "../shared/audit.ts";
import { HttpError, type PoppyContext } from "./app.ts";

export type CallContext = Omit<InternalContext, "gateway" | "requestId"> & { requestId?: string };

export interface ServicesPort {
    call<T>(service: string, method: string, path: string, ctx: CallContext, body?: unknown): Promise<T>;
}

export function contextFrom(brand: string, poppy: PoppyContext | undefined): CallContext {
    return {
        brand,
        sid: poppy?.verified.sid,
        clientId: poppy?.verified.clientId,
        userId: poppy?.verified.userId,
        accountId: poppy?.token?.accountId,
        scopes: poppy?.token?.scopes ?? [],
        // The Session JWT's jti names the Personal Agent's request in every internal call it causes.
        requestId: poppy?.verified.jti,
    };
}

export class HttpServices implements ServicesPort {
    private urls: Record<string, string>;
    private signer: InternalTokenSigner;
    private timeoutMs: number;

    private audit: AuditPort;

    constructor(urls: Record<string, string>, signer: InternalTokenSigner, timeoutMs: number, audit: AuditPort = new NoopAudit()) {
        this.urls = urls;
        this.signer = signer;
        this.timeoutMs = timeoutMs;
        this.audit = audit;
    }

    async call<T>(service: string, method: string, path: string, ctx: CallContext, body?: unknown): Promise<T> {
        const base = this.urls[service];
        if (!base) throw new Error(`no URL for service ${service}`);
        const requestId = ctx.requestId ?? randomUUID();
        const token = await this.signer.sign(service, { ...ctx, requestId });
        const ev = { action: `${method} ${path.split("?")[0]}`, target: service, sid: ctx.sid, clientId: ctx.clientId, userId: ctx.userId, accountId: ctx.accountId, scopes: ctx.scopes, requestId };
        let res: Response;
        try {
            res = await fetch(`${base}${path}`, {
            method,
            redirect: "error",
            signal: AbortSignal.timeout(this.timeoutMs),
            headers: {
                authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            });
        } catch (e) {
            this.audit.emit({ ...ev, outcome: "error", detail: (e as Error).name === "TimeoutError" ? "timeout" : (e as Error).message });
            throw e;
        }
        this.audit.emit({ ...ev, outcome: res.ok ? "ok" : res.status === 401 || res.status === 403 ? "denied" : "error", detail: `HTTP ${res.status}` });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (res.status === 404) throw new HttpError(404, { error: "not_found" });
        // A service refusing a scope means the gateway's own check let something through: report it
        // as the same OAuth error rather than a server error.
        if (res.status === 403 && json.error === "insufficient_scope") throw new HttpError(403, { error: "insufficient_scope" });
        if (res.status === 409) throw new HttpError(409, { error: String(json.error ?? "conflict") });
        if (!res.ok) throw new ServiceCallError(service, res.status, String(json.error ?? "error"));
        return json as T;
    }
}

export class ServiceCallError extends Error {
    readonly service: string;
    readonly status: number;
    readonly code: string;
    constructor(service: string, status: number, code: string) {
        super(`${service} answered ${status} ${code}`);
        this.service = service;
        this.status = status;
        this.code = code;
    }
}
