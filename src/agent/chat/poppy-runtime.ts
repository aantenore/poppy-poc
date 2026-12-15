// The chat's tools, implemented with the Personal Agent's Poppy clients. Discovery and the trust
// check run in code when the chat starts; credentials stay in this object and never reach
// the engine: results are reduced to domain fields first.
import { randomUUID } from "node:crypto";
import type { AppConfig } from "../../shared/config.ts";
import { brandById } from "../../shared/config.ts";
import type { MartaBrowser } from "../browser.ts";
import { discover, type Company } from "../discovery.ts";
import type { AgentHttp, AgentResponse } from "../http.ts";
import type { AgentIdentity } from "../identity.ts";
import { OAuthClient, type Tokens } from "../oauth.ts";
import { CompanySession, McpClient } from "../poppy-client.ts";
import type { BrandProfile } from "./brain.ts";
import type { ToolOutcome, ToolRuntime } from "./agent.ts";
import { LABEL_IN_CARD, notReturnable, statusLabel, toolByName } from "./tools.ts";
import { cartCard, labelCard, ordersCard, productsCard, type Card } from "./cards.ts";
import { sizeCode, sizeText } from "../../shared/sizes.ts";

type Item = { itemId: string; name: string; size?: string; price?: { amount: number; currency: string }; status?: string };
type Order = { orderId: string; placedAt: string; status: string; items: Item[]; payment?: { method?: string } };
type Money = { amount: number; currency: string };
type Cart = { items: { sku: string; name: string; size: string; quantity: number; price: Money }[]; total: Money };

// The Company's error codes in Marta's words; the raw code never reaches the chat.
const COMPANY_ERRORS: Record<string, string> = {
    item_not_returnable: "This item cannot be returned: it has already been returned or has not been delivered yet.",
    cart_empty: "The cart is empty: there is nothing to buy.",
    idempotency_key_reused: "The same request arrived with different data: the store refused it.",
    request_in_progress: "The same request is still in progress: try again shortly.",
    invalid_request: "The store did not accept the request data.",
    rate_limited: "Too many requests in a short time: try again shortly.",
    session_ended: "The session with the store has ended: restart the chat.",
    invalid_session: "The store did not accept the agent's session.",
};
const companyError = (res: AgentResponse) =>
    COMPANY_ERRORS[errorOf(res) ?? ""] ?? (res.status >= 500 ? "The store had a problem: try again later." : "The store refused the request.");

const challengeScopes = (res: AgentResponse) => (res.headers["www-authenticate"]?.match(/scope="([^"]+)"/)?.[1] ?? "").split(" ").filter(Boolean);
const errorOf = (res: AgentResponse) => (res.json as { error?: string } | undefined)?.error;

type CallOptions = { json?: unknown; headers?: Record<string, string>; timeoutMs?: number; withoutToken?: boolean; token?: string };
export type CatalogChannel = "openapi" | "mcp";
type Catalog = { products: any[] } | { error: string };

// What Marta is told when the agent had to open a new Session (5.5): the old one's cart is gone.
const SESSION_RENEWED = "The session with the store had expired: I opened a new one.";
const CART_LOST = "The previous cart is gone.";

export class PoppyRuntime implements ToolRuntime {
    private company: Company;
    private session: CompanySession;
    private newSession: () => CompanySession;
    private oauth: OAuthClient;
    private apiBase: string;
    private browser: () => MartaBrowser;
    private brandProfile: BrandProfile;
    private tokens: Tokens | undefined;
    private cartUsed = false; // something went into this Session's cart
    private notices: string[] = []; // said with the next tool result, in code's words
    private mcpUrl: string | undefined;
    private catalogChannel: () => CatalogChannel;
    private ordersChannel: CatalogChannel;
    private mcpToken: string | undefined; // for the MCP server alone (4.5), from the refresh token
    private mcp: McpClient | undefined; // one per Session: initialized once, then tool calls

    // `newSession`: a Session with a new, never reused sid (5.2), for when the Company ended the old one.
    // `catalogChannel`: where the catalogue search goes unless Marta names a channel.
    // `ordersChannel`: where the order history goes (chat.ordersChannel).
    constructor(init: { company: Company; newSession: () => CompanySession; oauth: OAuthClient; apiBase: string; browser: () => MartaBrowser; profile: BrandProfile; catalogChannel?: () => CatalogChannel; ordersChannel?: CatalogChannel }) {
        this.mcpUrl = ((init.company.document.apis ?? []) as { type: string; url: string }[]).find((a) => a.type === "mcp")?.url;
        this.catalogChannel = init.catalogChannel ?? (() => "openapi");
        this.ordersChannel = init.ordersChannel ?? "openapi";
        this.company = init.company;
        this.newSession = init.newSession;
        this.session = init.newSession();
        this.oauth = init.oauth;
        this.apiBase = init.apiBase;
        this.browser = init.browser;
        this.brandProfile = init.profile;
    }

    // Discovery and trust (spec 3) happen here, in code; a Company that fails them never
    // reaches the engine.
    static async create(opts: { config: AppConfig; identity: AgentIdentity; brandId: string; http: AgentHttp; browser: () => MartaBrowser; catalogChannel?: () => CatalogChannel }): Promise<PoppyRuntime> {
        const brand = brandById(opts.config, opts.brandId);
        const company = await discover(opts.http, brand.domain);
        const oauth = new OAuthClient(opts.identity, company, opts.http);
        const openapi = (company.document.apis ?? []).find((a: { type: string }) => a.type === "openapi");
        const desc = await opts.http.send("GET", openapi.url);
        const apiBase = (desc.json as { servers: { url: string }[] }).servers[0].url;
        const profile: BrandProfile = { name: brand.name, domain: company.domain };
        return new PoppyRuntime({ company, newSession: () => new CompanySession(opts.identity, company, opts.http), oauth, apiBase, browser: opts.browser, profile, catalogChannel: opts.catalogChannel, ordersChannel: opts.config.chat.ordersChannel });
    }

    profile(): BrandProfile {
        return this.brandProfile;
    }

    grantedScopes(): string[] {
        return this.tokens?.scopes ?? [];
    }

    async signIn(scopes: string[]): Promise<{ granted: string[] }> {
        const wanted = [...new Set([...this.grantedScopes(), ...scopes])];
        const browser = this.browser();
        browser.approve = (requested) => requested.filter((s) => wanted.includes(s)); // Marta approves only these
        this.tokens = await this.oauth.signIn(wanted, browser);
        this.session.accessToken = this.tokens.accessToken;
        this.mcpToken = undefined;
        return { granted: this.tokens.scopes };
    }

    async describeIrreversible(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        const d = await this.describe(name, args);
        const notice = this.takeNotices();
        if (!notice) return d;
        return "error" in d ? { error: `${notice} ${d.error}` } : { summary: `${notice} ${d.summary}` };
    }

    private async describe(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        if (name === "checkout") return this.describeCheckout();
        if (name !== "start_return") return { error: "Unexpected action." };
        const found = await this.findItem(String(args.order), String(args.item));
        if ("error" in found) return found;
        const { order, item } = found;
        // Marta is not asked to confirm what the shop would refuse.
        if (item.status && item.status !== "delivered") return { error: notReturnable(item.name, order.orderId, item.status) };
        const price = item.price ? `Refund of ${item.price.amount} ${item.price.currency} to the original payment method. ` : "";
        return {
            summary: `Return "${item.name}${item.size ? ` (${sizeText(item.size)})` : ""}" from order #${order.orderId} of ${order.placedAt}. Reason: "${String(args.reason)}". ${price}${this.irreversibleNote("returns:create")}`.trim(),
        };
    }

    async execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        const out = await this.run(name, args);
        const notice = this.takeNotices();
        if (!notice) return out;
        if (out.kind === "ok") return { ...out, data: { notice, ...(out.data as object) } };
        if (out.kind === "error") return { ...out, message: `${notice} ${out.message}` };
        return { ...out, reason: `${notice} ${out.reason}` };
    }

    private takeNotices(): string {
        const text = this.notices.join(" ");
        this.notices = [];
        return text;
    }

    private async run(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        switch (name) {
            case "search_products":
                return this.searchProducts(String(args.text), args.size ? String(args.size) : undefined, (args.channel as CatalogChannel | undefined) ?? this.catalogChannel());
            case "add_to_cart": {
                const sku = await this.resolveSku(String(args.product));
                if (sku && "error" in sku) return { kind: "error", message: sku.error };
                if (!sku) return { kind: "error", message: `No product found for "${String(args.product)}".` };
                const res = await this.call("POST", `${this.apiBase}/cart/items`, { json: { sku: sku.sku, ...(args.size ? { size: sizeCode(String(args.size)) } : {}), quantity: Number(args.quantity ?? 1) } });
                if (res.status === 400 && errorOf(res) === "invalid_request") return { kind: "error", message: `"${sku.name}" needs a valid size.` };
                if (res.status === 201) this.cartUsed = true;
                return this.outcome(name, res, (b: Cart) => this.cart(b), (b: Cart) => cartCard(b, this.origin, sizeText));
            }
            case "view_cart": {
                const res = await this.call("GET", `${this.apiBase}/cart`);
                return this.outcome(name, res, (b: Cart) => this.cart(b), (b: Cart) => cartCard(b, this.origin, sizeText));
            }
            case "checkout": {
                // One key for this purchase: a retry after a refresh or a new Session is the same request.
                const res = await this.call("POST", `${this.apiBase}/checkout`, { json: {}, headers: { "idempotency-key": randomUUID() }, timeoutMs: 20000 });
                if (res.status === 201) this.cartUsed = false;
                return this.outcome(name, res, (b: any) => ({ order_id: b.order_id, status: b.status, ...this.cart(b), shipping_address: b.shipping_address, payment: { method: b.payment?.method, simulated: b.payment?.simulated } }));
            }
            case "list_orders": {
                if (this.ordersChannel === "mcp" && this.mcpUrl) return this.mcpOrders(name);
                const res = await this.call("GET", `${this.apiBase}/orders`);
                return this.outcome(name, res, (b: any) => ({ orders: (b.orders ?? []).map((o: Order) => this.order(o)) }), (b: any) => ordersCard(b.orders ?? [], this.origin, sizeText, statusLabel));
            }
            case "order_details": {
                const res = await this.call("GET", `${this.apiBase}/orders/${encodeURIComponent(String(args.number))}`);
                return this.outcome(name, res, (b: Order) => this.order(b), (b: Order) => ordersCard([b], this.origin, sizeText, statusLabel));
            }
            case "start_return": {
                const found = await this.findItem(String(args.order), String(args.item));
                if ("error" in found) return { kind: "error", message: found.error };
                const res = await this.call("POST", `${this.apiBase}/orders/${encodeURIComponent(found.order.orderId)}/returns`, {
                    json: { item_id: found.item.itemId, reason: String(args.reason) },
                    headers: { "idempotency-key": randomUUID() },
                    timeoutMs: 20000,
                });
                // The label's link goes only to the card: the reply never carries it as text.
                const out = this.outcome(name, res, (b: any) => ({ return_id: b.return_id, status: statusLabel(b.status), refund: b.refund ? { amount: b.refund.amount, attempts: b.refund.attempts } : undefined }));
                const label = out.kind === "ok" ? labelCard(res.json, this.origin) : undefined;
                return label && out.kind === "ok" ? { ...out, data: { ...(out.data as object), label: LABEL_IN_CARD }, card: label } : out;
            }
            default:
                return { kind: "error", message: `Unexpected tool: ${name}.` };
        }
    }

    // ---- helpers ---------------------------------------------------------------------------

    // The shop's origin: images in cards must come from here.
    private get origin(): string {
        return `https://${this.company.domain}`;
    }

    private source(name: string): string {
        return `${this.brandProfile.name} · ${name}`;
    }

    private order(o: Order) {
        return { orderId: o.orderId, placedAt: o.placedAt, status: statusLabel(o.status), items: (o.items ?? []).map((i) => ({ name: i.name, size: sizeText(i.size), price: i.price, status: statusLabel(i.status) })) };
    }

    // A challenge from the Company becomes a consent request; other failures become short errors.
    // `card`: what the panel draws for this result, from the same body (never from the model).
    private outcome(name: string, res: AgentResponse, shape: (body: any) => unknown, card?: (body: any) => Card): ToolOutcome {
        if (res.status === 200 || res.status === 201 || res.status === 202) return { kind: "ok", data: shape(res.json ?? {}), source: this.source(name), ...(card ? { card: card(res.json ?? {}) } : {}) };
        if (res.status === 401 || res.status === 403) {
            const scopes = challengeScopes(res);
            const needed = scopes.length ? scopes : (toolByName(name)?.scopes ?? []);
            const missing = needed.filter((s) => !this.grantedScopes().includes(s));
            if (errorOf(res) !== "invalid_session" && needed.length) return { kind: "consent", scopes: missing.length ? missing : needed, reason: "The store asks for Marta's permission for this information." };
        }
        if (res.status === 404) return { kind: "error", message: "The store could not find it." };
        return { kind: "error", message: companyError(res) };
    }

    // The one way to the shop for every tool. An ended Session (5.5) is replaced once by a new one
    // with a new sid, keeping the tokens; the old Session's cart is gone and Marta is told. An expired
    // or revoked access token (invalid_token) is refreshed once (4.4); when it can't be, the tokens
    // are dropped and the request goes again without one: a call that needs no account works, one
    // that needs it gets the Company's challenge, which becomes the usual consent card. The same
    // options go again, so an Idempotency-Key is the same in the retry.
    private async call(method: string, url: string, opts: CallOptions = {}): Promise<AgentResponse> {
        let renewed = false;
        let refreshed = false;
        for (;;) {
            const res = await this.session.send(method, url, opts);
            if (!renewed && res.status === 400 && errorOf(res) === "session_ended") {
                renewed = true;
                this.renewSession();
            } else if (!refreshed && res.status === 401 && /invalid_token/.test(res.headers["www-authenticate"] ?? "") && this.session.accessToken) {
                refreshed = true;
                await this.refreshTokens();
            } else return res;
        }
    }

    private renewSession(): void {
        const token = this.session.accessToken;
        this.session = this.newSession();
        this.mcp = undefined;
        this.session.accessToken = token;
        this.notices.push(this.cartUsed ? `${SESSION_RENEWED} ${CART_LOST}` : SESSION_RENEWED);
        this.cartUsed = false;
    }

    private async refreshTokens(): Promise<boolean> {
        try {
            if (!this.tokens?.refreshToken) throw new Error("no refresh token");
            this.tokens = await this.oauth.refresh(this.tokens.refreshToken);
            this.session.accessToken = this.tokens.accessToken;
            return true;
        } catch {
            this.tokens = undefined;
            this.session.accessToken = undefined;
            return false;
        }
    }

    // undefined: no such product; an error: the shop could not answer (never taken for "not found").
    private async resolveSku(product: string): Promise<{ sku: string; name: string } | { error: string } | undefined> {
        const res = await this.call("GET", `${this.apiBase}/products?q=${encodeURIComponent(product)}`);
        if (res.status !== 200) return { error: `I cannot read the catalogue: ${companyError(res)}` };
        const list = ((res.json as any)?.products ?? res.json ?? []) as { sku: string; name: string }[];
        if (!Array.isArray(list)) return undefined;
        const wanted = product.trim().toLowerCase();
        return list.find((p) => p.name.toLowerCase() === wanted) ?? list.find((p) => p.sku.toLowerCase() === wanted) ?? list[0];
    }

    private async findItem(orderId: string, article: string): Promise<{ order: Order; item: Item } | { error: string }> {
        const res = await this.call("GET", `${this.apiBase}/orders/${encodeURIComponent(orderId)}`);
        if (res.status !== 200) return { error: res.status === 404 ? `Order #${orderId} does not exist.` : `I cannot read order #${orderId}: ${companyError(res)}` };
        const order = res.json as Order;
        const words = article.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const item = order.items.find((i) => i.itemId === article) ?? order.items.find((i) => words.some((w) => i.name.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 1)))));
        if (!item) return { error: `I cannot find "${article}" in order #${orderId}. Items: ${order.items.map((i) => i.name).join(", ")}.` };
        return { order, item };
    }

    private cart(c: Cart) {
        return { items: (c.items ?? []).map((i) => ({ name: i.name, size: sizeText(i.size), quantity: i.quantity, price: i.price })), total: c.total };
    }

    // The Company's own words on an irreversible scope, from poppy.json.
    private irreversibleNote(scope: string): string {
        return this.company.document.auth?.scope_hints?.[scope]?.changes === "irreversible" ? "The store states that it cannot be undone." : "";
    }

    // The catalogue answer: products with sizes, and stock for the first one (in a size, if asked).
    // The same function of the shop through the OpenAPI API or its MCP server: same data, same cards,
    // same Session; at the MCP server the call is signed out (its tokens would be issued for it, 4.5).
    private async searchProducts(text: string, size: string | undefined, channel: CatalogChannel): Promise<ToolOutcome> {
        const found = channel === "mcp" ? await this.mcpProducts(text) : await this.apiProducts(text);
        if ("error" in found) return { kind: "error", message: found.error };
        const raw = found.products;
        const via = channel === "mcp" ? { channel: "MCP" } : {};
        const products = raw.map((p) => ({ name: p.name, sku: p.sku, price: p.price, sizes: (p.sizes ?? []).map(sizeText), category: p.category, description: p.description }));
        if (!products.length) return { kind: "ok", data: { ...via, products }, source: this.source(channel === "mcp" ? "search_products (MCP)" : "search_products") };
        const card = productsCard(raw, this.origin, sizeText);
        const first = products[0];
        const code = size ? sizeCode(size) : undefined;
        const stock = channel === "mcp" ? await this.mcpAvailability(first.sku, code) : await this.apiAvailability(first.sku, code);
        const locations = stock?.map((l: any) => ({ name: l.name, type: l.type, quantity: l.quantity }));
        return { kind: "ok", data: { ...via, products, availability: locations ? { sku: first.sku, name: first.name, size: size ? sizeText(sizeCode(size)) : null, locations } : undefined }, source: this.source(channel === "mcp" ? "search_products (MCP)" : "search_products"), card };
    }

    private async apiProducts(text: string): Promise<Catalog> {
        const res = await this.call("GET", `${this.apiBase}/products?q=${encodeURIComponent(text)}`);
        if (res.status !== 200) return { error: `I cannot read the catalogue: ${companyError(res)}` };
        return { products: ((res.json as any)?.products ?? []) as any[] };
    }

    private async apiAvailability(sku: string, size: string | undefined): Promise<any[] | undefined> {
        const res = await this.call("GET", `${this.apiBase}/products/${encodeURIComponent(sku)}/availability${size ? `?size=${encodeURIComponent(size)}` : ""}`);
        return res.status === 200 ? (((res.json as any)?.locations ?? []) as any[]) : undefined;
    }

    // The MCP client of this Session, initialized on first use.
    private async mcpClient(): Promise<McpClient | { error: string }> {
        if (!this.mcpUrl) return { error: "The store does not offer the MCP server." };
        if (this.mcp?.initialized) return this.mcp;
        // Signed out, or with a token issued for the MCP server alone (4.5): never the API's token.
        const client = new McpClient((m, u, o) => this.call(m, u, { ...o, ...(this.mcpToken ? { token: this.mcpToken } : { withoutToken: true }) }), this.mcpUrl);
        const res = await client.initialize();
        if (res.status !== 200) return { error: `I cannot open the MCP server: ${companyError(res)}` };
        this.mcp = client;
        return client;
    }

    // Marta's orders through the MCP server: signed in with orders:read, the agent gets a token for
    // the MCP server alone with its refresh token (4.5, RFC 8707), with no new sign-in for Marta.
    private async mcpOrders(name: string): Promise<ToolOutcome> {
        if (!this.grantedScopes().includes("orders:read")) return { kind: "consent", scopes: ["orders:read"], reason: "The store asks for Marta's permission for this information." };
        for (let attempt = 0; attempt < 2; attempt++) {
            if (!this.mcpToken) {
                try {
                    const t = await this.oauth.refresh(this.tokens!.refreshToken, this.mcpUrl);
                    this.mcpToken = t.accessToken;
                    if (t.refreshToken && this.tokens) this.tokens = { ...this.tokens, refreshToken: t.refreshToken };
                } catch (e) {
                    return { kind: "error", message: `I cannot get a key for the MCP server: ${(e as Error).message}` };
                }
            }
            const client = await this.mcpClient();
            if ("error" in client) return { kind: "error", message: client.error };
            const { res, result, failed } = await client.callTool("list_orders", {});
            if (!failed) {
                const orders = ((result as any)?.orders ?? []) as Order[];
                return { kind: "ok", data: { channel: "MCP", orders: orders.map((o) => this.order(o)) }, source: this.source("list_orders (MCP)"), card: ordersCard(orders, this.origin, sizeText, statusLabel) };
            }
            if (res.status !== 401) return { kind: "error", message: `I cannot read the orders via MCP: ${res.status === 200 ? "the tool replied with an error." : companyError(res)}` };
            this.mcpToken = undefined; // expired: one new key, then once more
        }
        return { kind: "error", message: "I cannot read the orders via MCP." };
    }

    private async mcpProducts(text: string): Promise<Catalog> {
        const client = await this.mcpClient();
        if ("error" in client) return client;
        const { res, result, failed } = await client.callTool("search_products", { query: text });
        if (failed) return { error: `I cannot read the catalogue via MCP: ${res.status === 200 ? "the tool replied with an error." : companyError(res)}` };
        return { products: ((result as any)?.products ?? []) as any[] };
    }

    private async mcpAvailability(sku: string, size: string | undefined): Promise<any[] | undefined> {
        const client = await this.mcpClient();
        if ("error" in client) return undefined;
        const { result, failed } = await client.callTool("check_availability", { sku, ...(size ? { size } : {}) });
        return failed ? undefined : (((result as any)?.locations ?? []) as any[]);
    }

    // The checkout summary Marta confirms: written here from the Company's preview, never by the engine.
    private async describeCheckout(): Promise<{ summary: string } | { error: string }> {
        const res = await this.call("GET", `${this.apiBase}/checkout`);
        if (res.status !== 200) return { error: `I cannot prepare the purchase summary: ${companyError(res)}` };
        const p = res.json as Cart & { shipping_address: string; payment_method: string };
        if (!p.items?.length) return { error: "The cart is empty: add an item first." };
        const items = p.items.map((i) => `${i.name} (${sizeText(i.size)}) × ${i.quantity}, ${i.price.amount * i.quantity} ${i.price.currency}`).join("; ");
        return { summary: `Buy: ${items}. Total ${p.total.amount} ${p.total.currency}. Ship to: ${p.shipping_address}. Payment: ${p.payment_method}. ${this.irreversibleNote("orders:create")}`.trim() };
    }
}
