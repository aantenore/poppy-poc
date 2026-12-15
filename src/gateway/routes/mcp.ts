// MCP server (section 7): Streamable HTTP, stateless, with the catalogue search and availability of
// the OpenAPI API, through the same functions, which need no account, and the order history, which
// needs an access token issued for this server with orders:read. A request with the Session
// header is verified and belongs to that Session (signed out); one without it uses no Session claims.
// An access token is accepted only if issued for this server's url (4.5): any other is invalid_token,
// with the challenge pointing at this server's metadata.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { buildMcpResourceMetadata, MCP_PATH, mcpMetadataUrl, mcpUrl } from "../documents.ts";
import { bearerToken, header, HttpError, invalidToken } from "../app.ts";
import { contextFrom, type CallContext } from "../services.ts";
import { availability, searchProducts } from "./api.ts";
import { withImage } from "../images.ts";

export function mcpRoutes(app: FastifyInstance): void {
    const { config, brand, services, introspector } = app.gatewayDeps;
    const resource = mcpUrl(brand);
    const challengeParams = { resource_metadata: mcpMetadataUrl(brand) };

    app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60");
        return buildMcpResourceMetadata(config, brand);
    });

    async function callContext(req: FastifyRequest): Promise<CallContext> {
        if (header(req, "poppy-session") !== undefined) return contextFrom(brand.id, await app.requireSession(req, { tokenAudience: resource, challengeParams }));
        const token = bearerToken(req, challengeParams);
        if (!token) return contextFrom(brand.id, undefined);
        // Not a Poppy request (section 7, "Other MCP clients"): OAuth alone, no Session.
        const info = await introspector.introspect(token);
        if (!info || !info.audience.includes(resource)) throw invalidToken(challengeParams);
        return { brand: brand.id, sid: undefined, clientId: info.clientId, userId: undefined, accountId: info.accountId, scopes: info.scopes };
    }

    function buildServer(ctx: CallContext): McpServer {
        const server = new McpServer({ name: `${brand.id}-mcp`, version: "1.0.0" });
        const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });
        server.registerTool(
            "search_products",
            { description: "Searches products in the catalogue: name, code, price, sizes, photo", inputSchema: { query: z.string().max(80).describe("Text to search for") } },
            async ({ query }) => result(await searchProducts(services, brand, query, ctx)),
        );
        server.registerTool(
            "check_availability",
            { description: "Availability of a product, also by size, in the central warehouse and in the stores", inputSchema: { sku: z.string().max(40), size: z.string().max(8).optional() } },
            async ({ sku, size }) => result(await availability(services, sku, size, ctx)),
        );
        // Signed in: Marta's orders, with a token for this server (4.5) that carries orders:read, and only
        // in a verified Poppy Session: a bearer-only request skips the Session checks (blocked agents,
        // ended Sessions), so it reaches no account data.
        server.registerTool(
            "list_orders",
            { description: "Marta's orders, newest first: needs an access token for this server with orders:read", inputSchema: {} },
            async () => {
                if (!ctx.sid) return { content: [{ type: "text" as const, text: "invalid_session: the order history needs the Poppy-Session header" }], isError: true };
                if (!ctx.accountId || !ctx.scopes?.includes("orders:read")) return { content: [{ type: "text" as const, text: "insufficient_scope: orders:read" }], isError: true };
                const res = await services.call<{ orders: { items: { image?: unknown }[] }[] }>("orders", "GET", "/orders", ctx);
                return result({ orders: res.orders.map((o) => ({ ...o, items: o.items.map((i) => withImage(brand, i)) })) });
            },
        );
        return server;
    }

    app.post(MCP_PATH, async (req, reply) => {
        const ctx = await callContext(req);
        const server = buildServer(ctx);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        reply.hijack();
        reply.raw.on("close", () => {
            void transport.close();
            void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req.raw, reply.raw, req.body);
    });

    // Stateless server: no stream to open and no MCP session to end.
    const notAllowed = async () => {
        throw new HttpError(405, { error: "method_not_allowed" }, { allow: "POST" });
    };
    app.get(MCP_PATH, notAllowed);
    app.delete(MCP_PATH, notAllowed);
}
