import type { FastifyInstance } from "fastify";
import type { AuditEvent } from "../../src/shared/audit.ts";
import type { AuditPort } from "../../src/shared/audit.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { InternalAuthError, type InternalContext } from "../../src/shared/internal-auth.ts";
import { buildService, type RouteFactory } from "../../src/services/kit.ts";

export const ADMIN = "admin-secret";

export const marta: InternalContext = {
    gateway: "gateway-aurora-outdoor",
    brand: "aurora-outdoor",
    sid: "sid_1",
    clientId: "agent.example",
    userId: "usr_1",
    accountId: "acc_marta_rossi",
    scopes: ["orders:read", "returns:create", "loyalty:read"],
    requestId: "req_1",
};

export class CapturingAudit implements AuditPort {
    events: Omit<AuditEvent, "at" | "component">[] = [];
    emit(e: Omit<AuditEvent, "at" | "component">): void {
        this.events.push(e);
    }
}

export type Harness = { app: FastifyInstance; audit: CapturingAudit; ctx: { current: InternalContext | undefined } };

// Builds a service with a fake verifier: `ctx.current` is the identity of the next requests
// (undefined means a missing service token).
export async function harness(name: string, routes: RouteFactory, opts: { delayMs?: number; authenticate?: boolean } = {}): Promise<Harness> {
    const config = loadConfig();
    config.faults.payments.responseDelayMs = opts.delayMs ?? 5;
    const audit = new CapturingAudit();
    const ctx: Harness["ctx"] = { current: marta };
    let reset = () => {};
    const app = buildService({
        name,
        gatewayJwks: {},
        adminToken: ADMIN,
        audit,
        authenticate: opts.authenticate,
        verifier: {
            async verify() {
                if (!ctx.current) throw new InternalAuthError(401, "unauthorized", "service token missing");
                return ctx.current;
            },
        },
        reset: () => reset(),
    });
    reset = routes(app, { config, audit, adminToken: ADMIN });
    await app.ready();
    return { app, audit, ctx };
}
