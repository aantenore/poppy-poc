// Signed-in OpenAPI operations: orders, returns and loyalty points. Each declares its scopes in the
// OpenAPI description and enforces them here (section 7); services check them again.
import type { FastifyInstance } from "fastify";
import { API_BASE } from "../documents.ts";
import { HttpError } from "../app.ts";
import { requireScopes } from "../scopes.ts";
import { contextFrom } from "../services.ts";
import { IdempotencyKeys } from "../idempotency.ts";
import { ReturnOrchestrator } from "../orchestrator.ts";

export const RETURN_SCOPES = ["orders:read", "returns:create"];

export function accountRoutes(app: FastifyInstance): void {
    const { config, brand, services } = app.gatewayDeps;
    const audit = app.gatewayDeps.audit;
    const orchestrator = new ReturnOrchestrator(services, config, audit, brand.origin);
    const keys = new IdempotencyKeys(config.orchestration.idempotencyKeySeconds);
    app.onReset(() => keys.clear());

    app.get(`${API_BASE}/orders`, async (req) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, ["orders:read"]);
        return services.call("orders", "GET", "/orders", contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/orders/:id`, async (req) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, ["orders:read"]);
        return services.call("orders", "GET", `/orders/${encodeURIComponent((req.params as { id: string }).id)}`, contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/returns`, async (req) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, ["orders:read"]);
        return services.call("returns", "GET", "/returns", contextFrom(brand.id, poppy));
    });

    app.get(`${API_BASE}/loyalty`, async (req) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, ["loyalty:read"]);
        return services.call("loyalty", "GET", "/points", contextFrom(brand.id, poppy));
    });

    // One request from the Personal Agent; the gateway coordinates the services behind it.
    app.post(`${API_BASE}/orders/:id/returns`, async (req, reply) => {
        const poppy = await app.requireSession(req);
        requireScopes(poppy, RETURN_SCOPES);
        const body = req.body as { item_id?: unknown; reason?: unknown } | undefined;
        if (typeof body?.item_id !== "string" || (body.reason !== undefined && typeof body.reason !== "string"))
            throw new HttpError(400, { error: "invalid_request" });
        const orderId = (req.params as { id: string }).id;
        const key = req.headers["idempotency-key"];
        const ctx = contextFrom(brand.id, poppy);
        const result = await keys.run(`${poppy.token!.accountId}`, typeof key === "string" ? key : undefined, { orderId, ...body }, async () => {
            const r = await orchestrator.returnItem(ctx, { orderId, itemId: body.item_id as string, reason: (body.reason as string) ?? "" }, `${poppy.token!.accountId}:${key}`);
            return { status: r.status === "completed" ? 201 : 202, body: r, keep: r.status === "completed" };
        });
        if (result.replayed) reply.header("idempotent-replayed", "true");
        return reply.code(result.status).send(result.body);
    });
}
