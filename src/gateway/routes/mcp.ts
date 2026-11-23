// MCP server (section 7): Streamable HTTP, stateless. Requests with the Session header are verified
// and belong to the Session; MCP clients that don't implement Poppy use OAuth alone and belong to
// no Session. Access tokens must be issued for this server's url (4.5).
import type { FastifyInstance, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { buildMcpResourceMetadata, MCP_PATH, mcpMetadataUrl, mcpUrl } from "../documents.ts";
import { accountRequired, bearerToken, header, HttpError, insufficientScope, invalidToken } from "../app.ts";
import { contextFrom, type CallContext } from "../services.ts";
import { availability } from "./api.ts";

export function mcpRoutes(app: FastifyInstance): void {
    const { config, brand, services, introspector } = app.gatewayDeps;
    const resource = mcpUrl(brand);
    const challengeParams = { resource_metadata: mcpMetadataUrl(brand) };
    const mcpScopes = Object.keys(config.scopes).filter((s) => s !== "poppy:browser-sign-in");

    app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, async (_req, reply) => {
        reply.header("cache-control", "public, max-age=60");
        return buildMcpResourceMetadata(config, brand, mcpScopes);
    });

    async function callContext(req: FastifyRequest): Promise<CallContext> {
        if (header(req, "poppy-session") !== undefined) {
            const poppy = await app.requireSession(req, { tokenAudience: resource, challengeParams });
            return contextFrom(brand.id, poppy);
        }
        // Not a Poppy request: OAuth alone, no Session (section 7, "Other MCP clients").
        const token = bearerToken(req, challengeParams);
        if (!token) throw accountRequired(mcpScopes, challengeParams);
        const info = await introspector.introspect(token);
        if (!info || !info.audience.includes(resource)) throw invalidToken(challengeParams);
        return { brand: brand.id, sid: undefined, clientId: info.clientId, userId: undefined, accountId: info.accountId, scopes: info.scopes };
    }

    function buildServer(ctx: CallContext): McpServer {
        const server = new McpServer({ name: `${brand.id}-mcp`, version: "1.0.0" });
        const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });
        server.registerTool(
            "search_products",
            { description: "Cerca prodotti nel catalogo", inputSchema: { query: z.string().describe("Testo da cercare") } },
            async ({ query }) => text(await services.call("catalog", "GET", `/products?q=${encodeURIComponent(query)}`, ctx)),
        );
        server.registerTool(
            "check_availability",
            {
                description: "Disponibilità di un prodotto per taglia nel magazzino centrale e nei negozi",
                inputSchema: { sku: z.string(), size: z.string().optional() },
            },
            async ({ sku, size }) => text(await availability(services, sku, size, ctx)),
        );
        server.registerTool(
            "get_loyalty_points",
            { description: "Saldo punti fedeltà del cliente (richiede accesso con loyalty:read)", inputSchema: {} },
            async () => text(await services.call("loyalty", "GET", "/points", ctx)),
        );
        return server;
    }

    // Tools that need the account: the scopes are checked at the HTTP layer, so the Personal Agent
    // gets the usual 401/403 challenge with resource_metadata (section 7).
    const TOOL_SCOPES: Record<string, string[]> = { get_loyalty_points: ["loyalty:read"] };
    function checkToolScopes(body: unknown, ctx: CallContext): void {
        const msg = body as { method?: string; params?: { name?: string } } | undefined;
        if (msg?.method !== "tools/call") return;
        const needed = TOOL_SCOPES[msg.params?.name ?? ""];
        if (!needed) return;
        if (!ctx.accountId) throw accountRequired(needed, challengeParams);
        if (needed.some((sc) => !ctx.scopes.includes(sc))) throw insufficientScope(needed, challengeParams);
    }

    app.post(MCP_PATH, async (req, reply) => {
        const ctx = await callContext(req);
        checkToolScopes(req.body, ctx);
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
