// The Personal Agent's way to the shop when keys and Sessions expire, against a fake shop: an
// expired access token is refreshed once, a token that can't be refreshed is dropped, an ended
// Session is replaced by a new one (5.5) and Marta is told, a shop error is never "not found".
import { beforeAll, describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { PoppyRuntime } from "../../src/agent/chat/poppy-runtime.ts";
import { CompanySession } from "../../src/agent/poppy-client.ts";
import type { Company } from "../../src/agent/discovery.ts";
import type { AgentHttp, AgentResponse } from "../../src/agent/http.ts";
import { AgentIdentity } from "../../src/agent/identity.ts";
import { OAuthClient } from "../../src/agent/oauth.ts";
import type { MartaBrowser } from "../../src/agent/browser.ts";

const SHOP = "https://aurora-outdoor.localhost";
const API = `${SHOP}/api/v1`;
const ISSUER = "https://login.aurora-group.localhost";
const JACKET = { sku: "OUT-JKT-STORM", name: "Giacca Stormline", price: { amount: 189, currency: "EUR" }, sizes: ["S", "M"], image: `${SHOP}/images/storm.jpg` };

type Sent = { method: string; path: string; sid: string; token?: string; key?: string; rpc?: { method: string; params?: any } };
type Reply = { status: number; json?: unknown; headers?: Record<string, string> };

// A fake shop: `answer` decides each response; every request is recorded with its Session id and token.
function shop(answer: (r: Sent, n: number) => Reply | undefined) {
    const sent: Sent[] = [];
    const http = {
        async send(method: string, url: string, opts: { headers?: Record<string, string>; form?: Record<string, string>; json?: any } = {}): Promise<AgentResponse> {
            const h = opts.headers ?? {};
            const path = new URL(url).pathname;
            const r: Sent = { method, path, sid: h["poppy-session"] ? String(decodeJwt(h["poppy-session"]).sid) : "", token: h.authorization?.slice(7), key: h["idempotency-key"], ...(path === "/mcp" ? { rpc: opts.json } : {}) };
            sent.push(r);
            let out: Reply | undefined;
            if (path === "/token") out = answer(r, sent.length) ?? { status: 200, json: { access_token: "fresh", refresh_token: "r2", token_type: "Bearer", expires_in: 60, scope: "orders:read orders:create returns:create" } };
            else out = answer(r, sent.length);
            out ??= path === "/mcp" ? mcpReply(r) : path === "/api/v1/products" ? { status: 200, json: { products: [JACKET] } } : path.endsWith("/availability") ? { status: 200, json: STOCK } : path === "/api/v1/cart" ? { status: 200, json: { items: [], total: { amount: 0, currency: "EUR" } } } : { status: 200, json: {} };
            return { status: out.status, url, headers: out.headers ?? {}, text: JSON.stringify(out.json ?? {}), json: out.json, call: {} as never } as AgentResponse;
        },
    } as unknown as AgentHttp;
    return { http, sent };
}

// The shop's MCP server: the same data as the OpenAPI operations, as tool results.
const STOCK = { locations: [{ name: "Magazzino centrale Verona", type: "warehouse", quantity: 12 }] };
function mcpReply(r: Sent): Reply {
    const m = r.rpc!;
    if (m.method === "initialize") return { status: 200, json: { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "s", version: "1" } } } };
    if (m.method === "notifications/initialized") return { status: 202 };
    const content = m.params.name === "search_products" ? { products: [JACKET] } : STOCK;
    return { status: 200, json: { jsonrpc: "2.0", id: 2, result: { content: [], structuredContent: content } } };
}

let identity: AgentIdentity;
beforeAll(async () => {
    identity = await AgentIdentity.create({ id: "demo-agent", name: "Demo Agent", origin: "https://demo-agent.localhost", delegationSeconds: 3600 });
});

const company: Company = { domain: "aurora-outdoor.localhost", origin: SHOP, identifier: ISSUER, issuer: ISSUER, asMetadata: { token_endpoint: `${ISSUER}/token`, grant_types_supported: ["authorization_code", "refresh_token"] }, document: { apis: [{ type: "openapi", url: `${SHOP}/openapi.json` }, { type: "mcp", url: `${SHOP}/mcp` }] } };

// A runtime signed in with an access token that the shop is about to call expired.
function runtime(http: AgentHttp, signedIn = true, channel: "openapi" | "mcp" = "openapi") {
    const rt = new PoppyRuntime({ company, newSession: () => new CompanySession(identity, company, http), oauth: new OAuthClient(identity, company, http), apiBase: API, browser: () => ({}) as MartaBrowser, profile: { name: "Aurora Outdoor", domain: company.domain }, catalogChannel: () => channel });
    if (signedIn) Object.assign(rt as unknown as { tokens: unknown }, { tokens: { accessToken: "old", refreshToken: "r1", scopes: ["orders:read", "orders:create", "returns:create"], expiresIn: 60 } });
    if (signedIn) (rt as unknown as { session: CompanySession }).session.accessToken = "old";
    return rt;
}

const expired: Reply = { status: 401, json: { error: "invalid_token" }, headers: { "www-authenticate": 'Bearer error="invalid_token"' } };
const ended: Reply = { status: 400, json: { error: "session_ended" } };

describe("an expired access token", () => {
    it("on the catalogue: refreshed once, then the same request again with the new token", async () => {
        const { http, sent } = shop((r) => (r.path === "/api/v1/products" && r.token === "old" ? expired : undefined));
        const out = await runtime(http).execute("cerca_prodotti", { testo: "giacca" });
        expect(out.kind).toBe("ok");
        expect(sent.map((s) => `${s.method} ${s.path} ${s.token ?? "-"}`).slice(0, 3)).toEqual(["GET /api/v1/products old", "POST /token -", "GET /api/v1/products fresh"]);
    });

    it("on the cart, when the refresh fails too: the token is dropped and the cart works without it", async () => {
        const { http, sent } = shop((r) => (r.path === "/token" ? { status: 400, json: { error: "invalid_grant" } } : r.token === "old" ? expired : r.path === "/api/v1/cart/items" ? { status: 201, json: { items: [{ ...JACKET, size: "M", quantity: 1 }], total: { amount: 189, currency: "EUR" } } } : undefined));
        const rt = runtime(http);
        const out = await rt.execute("aggiungi_al_carrello", { prodotto: "giacca", taglia: "M" });
        expect(out.kind).toBe("ok");
        expect(sent.filter((s) => s.path === "/api/v1/cart/items").map((s) => s.token ?? "-")).toEqual(["-"]);
        expect(rt.grantedScopes()).toEqual([]); // a later account action asks for consent again
    });

    it("on an account call, when the refresh fails: the shop's challenge becomes the consent card", async () => {
        const { http } = shop((r) => (r.path === "/token" ? { status: 400, json: { error: "invalid_grant" } } : r.path === "/api/v1/orders" ? (r.token ? expired : { status: 401, json: { error: "unauthorized" }, headers: { "www-authenticate": 'Bearer scope="orders:read"' } }) : undefined));
        const out = await runtime(http).execute("elenca_ordini", {});
        expect(out).toMatchObject({ kind: "consent", scopes: ["orders:read"] });
    });

    it("a purchase retried after a refresh carries the same Idempotency-Key", async () => {
        const { http, sent } = shop((r) => (r.path === "/api/v1/checkout" ? (r.token === "old" ? expired : { status: 201, json: { order_id: "1043", status: "confirmed", items: [], total: { amount: 0, currency: "EUR" } } }) : undefined));
        await runtime(http).execute("checkout", {});
        const keys = sent.filter((s) => s.path === "/api/v1/checkout").map((s) => s.key);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
    });
});

describe("an ended Session (5.5)", () => {
    it("a new Session with a new sid, the same request once more, and Marta is told the cart is gone", async () => {
        let ends = 0;
        const { http, sent } = shop((r) => {
            if (r.path === "/api/v1/cart/items") return { status: 201, json: { items: [{ ...JACKET, size: "M", quantity: 1 }], total: { amount: 189, currency: "EUR" } } };
            if (r.path === "/api/v1/cart" && ends++ === 0) return ended;
            return undefined;
        });
        const rt = runtime(http, false);
        await rt.execute("aggiungi_al_carrello", { prodotto: "giacca", taglia: "M" });
        const out = await rt.execute("vedi_carrello", {});
        const carts = sent.filter((s) => s.path === "/api/v1/cart");
        expect(carts).toHaveLength(2);
        expect(carts[1].sid).not.toBe(carts[0].sid); // never reused
        expect(out.kind === "ok" && (out.data as { avviso?: string }).avviso).toBe("La sessione col negozio era scaduta: ne ho aperta una nuova. Il carrello di prima non c'è più.");
    });

    it("keeps the tokens in the new Session; if that one ends too, the request is not sent again", async () => {
        const { http, sent } = shop((r) => (r.path === "/api/v1/orders" ? ended : undefined));
        const out = await runtime(http).execute("elenca_ordini", {});
        const orders = sent.filter((s) => s.path === "/api/v1/orders");
        expect(orders.map((s) => s.token)).toEqual(["old", "old"]);
        expect(out.kind).toBe("error");
        expect(out.kind === "error" && out.message).toMatch(/^La sessione col negozio era scaduta: ne ho aperta una nuova\. .*ricomincia la chat/);
    });
});

describe("a shop error is not an empty result", () => {
    it("a 5xx on the catalogue says the shop could not answer, never 'no products'", async () => {
        const { http } = shop((r) => (r.path === "/api/v1/products" ? { status: 502, json: { error: "server_error" } } : undefined));
        const rt = runtime(http, false);
        const search = await rt.execute("cerca_prodotti", { testo: "borraccia" });
        expect(search).toEqual({ kind: "error", message: "Non riesco a leggere il catalogo: Il negozio ha avuto un problema: riprova più tardi." });
        const add = await rt.execute("aggiungi_al_carrello", { prodotto: "borraccia" });
        expect(add.kind === "error" && add.message).toMatch(/^Non riesco a leggere il catalogo/);
    });
});

describe("the catalogue through the MCP server", () => {
    it("same cards as OpenAPI, same Session, no token at the MCP server even when signed in", async () => {
        const viaApi = await runtime(shop(() => undefined).http).execute("cerca_prodotti", { testo: "giacca", taglia: "M" });
        const { http, sent } = shop(() => undefined);
        const rt = runtime(http, true, "mcp");
        const viaMcp = await rt.execute("cerca_prodotti", { testo: "giacca", taglia: "M" });
        expect(viaMcp.kind === "ok" && viaMcp.card).toEqual(viaApi.kind === "ok" && viaApi.card);
        expect(viaMcp.kind === "ok" && (viaMcp.data as any).availability).toEqual(viaApi.kind === "ok" && (viaApi.data as any).availability);
        expect(viaMcp.kind === "ok" && (viaMcp.data as any).canale).toBe("MCP");
        expect(sent.map((s) => s.rpc?.params?.name ?? s.rpc?.method)).toEqual(["initialize", "notifications/initialized", "search_products", "check_availability"]);
        expect(sent.every((s) => s.path === "/mcp" && !s.token)).toBe(true);
        expect(new Set(sent.map((s) => s.sid)).size).toBe(1);
        expect(sent[3].rpc?.params.arguments).toEqual({ sku: "OUT-JKT-STORM", size: "M" });
        // Opened once per Session: the next search goes straight to the tool.
        await rt.execute("cerca_prodotti", { testo: "zaino" });
        expect(sent.slice(4).map((s) => s.rpc?.params?.name)).toEqual(["search_products", "check_availability"]);
    });

    it("the channel Marta names wins over the setting; a tool error is an error, not 'no products'", async () => {
        const { http, sent } = shop((r) => (r.rpc?.params?.name === "search_products" ? { status: 200, json: { jsonrpc: "2.0", id: 2, result: { isError: true, content: [{ type: "text", text: "boom" }] } } } : undefined));
        const out = await runtime(http, false, "openapi").execute("cerca_prodotti", { testo: "giacca", canale: "mcp" });
        expect(sent[0].path).toBe("/mcp");
        expect(out).toEqual({ kind: "error", message: "Non riesco a leggere il catalogo via MCP: lo strumento ha risposto con un errore." });
    });
});
