// Discovery documents and the Session probe.
import type { FastifyInstance } from "fastify";
import { buildPoppyJson, buildProtectedResourceMetadata } from "../documents.ts";

export function discoveryRoutes(app: FastifyInstance): void {
    const { config, brand } = app.gatewayDeps;

    app.get("/.well-known/poppy.json", async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60").type("application/json");
        return buildPoppyJson(config, brand);
    });

    app.get("/.well-known/oauth-protected-resource", async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60").type("application/json");
        return buildProtectedResourceMetadata(config, brand);
    });

    // The current Session as the Company sees it. Uses Session state, so it always verifies.
    app.get("/api/v1/session", async (req, reply) => {
        const { session, token } = await app.requireSession(req);
        reply.header("cache-control", "no-store");
        return {
            brand: brand.id,
            signed_in: token !== undefined,
            scopes: token?.scopes ?? [],
            started_at: new Date(session.createdAt).toISOString(),
        };
    });
}
