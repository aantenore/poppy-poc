// Discovery documents, the Session probe and the website's public pages.
import type { FastifyInstance } from "fastify";
import { buildPoppyJson, buildProtectedResourceMetadata } from "../documents.ts";
import { HttpError } from "../app.ts";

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

    const page = (title: string, body: string) =>
        `<!doctype html><html lang="it"><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}</html>`;

    // A page fetched without a browser may carry the Session header; it is verified (5.2, 5.3) and
    // always signed out: an access token is not accepted on website pages.
    async function pageSession(req: import("fastify").FastifyRequest): Promise<void> {
        if (req.headers["poppy-session"] === undefined) return;
        if (req.headers.authorization) throw new HttpError(400, { error: "invalid_session" });
        await app.requireSession(req);
    }

    // Website pages for ordinary signed-out browsing (section 6).
    app.get("/", async (req, reply) => {
        await pageSession(req);
        return reply.type("text/html; charset=utf-8").send(page(brand.name, `<p>${brand.description}</p>`));
    });
    app.get("/gift-card", async (req, reply) => {
        await pageSession(req);
        return reply.type("text/html; charset=utf-8").send(page("Gift card", "<p>Le gift card si usano alla cassa del sito o in negozio.</p>"));
    });
}
