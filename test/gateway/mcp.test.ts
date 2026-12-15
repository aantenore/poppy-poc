// The MCP server next to the OpenAPI API: listed in poppy.json, its own protected resource
// metadata, the same catalogue data through the same functions, the Session header verified as on
// the API, and tokens accepted only if issued for the server's url (section 7, 4.5).
import { describe, expect, it } from "vitest";
import { buildGateway, HttpError, type GatewayDeps } from "../../src/gateway/app.ts";
import type { ServicesPort } from "../../src/gateway/services.ts";
import { SessionStore } from "../../src/gateway/session-store.ts";
import type { TokenInfo } from "../../src/gateway/tokens.ts";
import { NoopAudit } from "../../src/shared/audit.ts";
import { brandById, loadConfig } from "../../src/shared/config.ts";

const config = loadConfig();
const brand = brandById(config, "aurora-outdoor");
const MCP = `${brand.origin}/mcp`;
const PRODUCTS = { products: [{ sku: "OUT-JKT-STORM", name: "Stormline Jacket", price: { amount: 189, currency: "EUR" }, sizes: ["S", "M"], image: "images/storm.jpg" }] };
const STOCK = { sku: "OUT-JKT-STORM", size: "M", locations: [{ name: "Verona central warehouse", type: "warehouse", quantity: 12 }] };
const TOKENS: Record<string, TokenInfo> = {
    "api-token": { active: true, clientId: "https://demo-agent.localhost", accountId: "acc-1", scopes: ["orders:read"], audience: [config.group.defaultAudience], expiresAt: 0 },
};

function gateway() {
    const sids: (string | undefined)[] = [];
    const services: ServicesPort = {
        async call<T>(service: string, _method: string, path: string, ctx: { sid?: string }): Promise<T> {
            sids.push(ctx.sid);
            if (service === "catalog" && path.startsWith("/products?")) return structuredClone(PRODUCTS) as T;
            if (service === "catalog" && path === "/products/OUT-JKT-STORM") return structuredClone(PRODUCTS.products[0]) as T;
            if (service === "inventory" && path.startsWith("/availability/OUT-JKT-STORM")) return structuredClone(STOCK) as T;
            throw new HttpError(404, { error: "not_found" });
        },
    };
    // The Session header is "verified" by naming its sid; the signature checks have their own tests.
    const verifier = { verify: async (r: { sessionHeader?: string }) => ({ clientId: "https://demo-agent.localhost", sid: r.sessionHeader ?? "", userId: "u-1", agentId: undefined, jti: "j", protocolVersion: "1.0", extensions: undefined }) };
    const introspector = { introspect: async (t: string) => TOKENS[t], clear: () => {} };
    const deps: GatewayDeps = { config, brand, verifier: verifier as never, introspector, sessions: new SessionStore({ idleSeconds: 600, endedMemorySeconds: 600 }), services, isBlocked: () => false, audit: new NoopAudit() };
    return { app: buildGateway(deps), sids };
}

const rpc = (method: string, params: unknown, id = 1) => ({ jsonrpc: "2.0", id, method, params });
const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };
const init = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });

describe("MCP server", () => {
    it("is listed in poppy.json next to the OpenAPI API, with its own resource metadata naming the issuer", async () => {
        const { app } = gateway();
        const doc = (await app.inject({ url: "/.well-known/poppy.json" })).json();
        expect(doc.apis.map((a: { type: string; url: string }) => [a.type, a.url])).toEqual([["openapi", `${brand.origin}/openapi.json`], ["mcp", MCP]]);
        const prm = (await app.inject({ url: "/.well-known/oauth-protected-resource/mcp" })).json();
        expect(prm).toMatchObject({ resource: MCP, authorization_servers: [config.issuer] });
    });

    it("signed out: same products and availability as the OpenAPI operations, in the same Session", async () => {
        const { app, sids } = gateway();
        const session = { "poppy-session": "sid-A", "poppy-version": "1.0" };
        const api = (await app.inject({ url: "/api/v1/products?q=jacket", headers: session })).json();
        const opened = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, ...session }, payload: init });
        expect(opened.statusCode).toBe(200);
        expect(opened.json().result.serverInfo.name).toBe("aurora-outdoor-mcp");
        const found = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, ...session, "mcp-protocol-version": "2025-06-18" }, payload: rpc("tools/call", { name: "search_products", arguments: { query: "jacket" } }, 2) });
        expect(found.json().result.structuredContent).toEqual(api);
        expect(api.products[0].image).toBe(`${brand.origin}/images/storm.jpg`);
        const stockApi = (await app.inject({ url: "/api/v1/products/OUT-JKT-STORM/availability?size=M", headers: session })).json();
        const stock = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, ...session, "mcp-protocol-version": "2025-06-18" }, payload: rpc("tools/call", { name: "check_availability", arguments: { sku: "OUT-JKT-STORM", size: "M" } }, 3) });
        expect(stock.json().result.structuredContent).toEqual(stockApi);
        expect(new Set(sids)).toEqual(new Set(["sid-A"]));
    });

    it("without the Session header: signed-out calls with no Session claims", async () => {
        const { app, sids } = gateway();
        const res = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, "mcp-protocol-version": "2025-06-18" }, payload: rpc("tools/call", { name: "search_products", arguments: { query: "jacket" } }) });
        expect(res.json().result.structuredContent.products).toHaveLength(1);
        expect(sids).toEqual([undefined]);
    });

    it("a token not issued for the MCP server is invalid_token, with resource_metadata in the challenge", async () => {
        const { app } = gateway();
        const challenge = `Bearer error="invalid_token", resource_metadata="${brand.origin}/.well-known/oauth-protected-resource/mcp"`;
        for (const headers of [{ authorization: "Bearer invented" }, { authorization: "Bearer api-token", "poppy-session": "sid-A", "poppy-version": "1.0" }]) {
            const res = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, ...headers }, payload: init });
            expect(res.statusCode).toBe(401);
            expect(res.headers["www-authenticate"]).toBe(challenge);
        }
    });

    it("offers the catalogue tools and the order history; GET and DELETE are not allowed", async () => {
        const { app } = gateway();
        const list = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, "mcp-protocol-version": "2025-06-18" }, payload: rpc("tools/list", {}) });
        expect(list.json().result.tools.map((t: { name: string }) => t.name)).toEqual(["search_products", "check_availability", "list_orders"]);
        // Signed out, the order history is refused: it needs a token for this server with orders:read.
        const orders = await app.inject({ method: "POST", url: "/mcp", headers: { ...MCP_HEADERS, "mcp-protocol-version": "2025-06-18" }, payload: rpc("tools/call", { name: "list_orders", arguments: {} }) });
        // Without a verified Poppy Session no account data, whatever the token.
        expect(orders.json().result).toMatchObject({ isError: true, content: [{ text: "invalid_session: the order history needs the Poppy-Session header" }] });
        expect((await app.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);
        expect((await app.inject({ method: "DELETE", url: "/mcp" })).statusCode).toBe(405);
    });
});
