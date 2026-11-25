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
import { CompanySession } from "../poppy-client.ts";
import type { BrandProfile } from "./brain.ts";
import type { ToolOutcome, ToolRuntime } from "./agent.ts";
import { notReturnable, statusIt, toolByName } from "./tools.ts";
import { cartCard, ordersCard, productsCard, type Card } from "./cards.ts";
import { sizeCode, sizeText } from "../../shared/sizes.ts";

type Item = { itemId: string; name: string; size?: string; price?: { amount: number; currency: string }; status?: string };
type Order = { orderId: string; placedAt: string; status: string; items: Item[]; payment?: { method?: string } };
type Money = { amount: number; currency: string };
type Cart = { items: { sku: string; name: string; size: string; quantity: number; price: Money }[]; total: Money };

// The Company's error codes in Marta's words; the raw code never reaches the chat.
const COMPANY_ERRORS: Record<string, string> = {
    item_not_returnable: "Questo articolo non si può rendere: risulta già reso o non ancora consegnato.",
    cart_empty: "Il carrello è vuoto: non c'è niente da acquistare.",
    idempotency_key_reused: "La stessa richiesta è arrivata con dati diversi: il negozio l'ha rifiutata.",
    request_in_progress: "La stessa richiesta è ancora in corso: riprova tra poco.",
    invalid_request: "Il negozio non ha accettato i dati della richiesta.",
    rate_limited: "Troppe richieste in poco tempo: riprova tra poco.",
    session_ended: "La sessione con il negozio è terminata: ricomincia la chat.",
    invalid_session: "Il negozio non ha accettato la sessione dell'agente.",
};
const companyError = (res: AgentResponse) =>
    COMPANY_ERRORS[errorOf(res) ?? ""] ?? (res.status >= 500 ? "Il negozio ha avuto un problema: riprova più tardi." : "Il negozio ha rifiutato la richiesta.");

const challengeScopes = (res: AgentResponse) => (res.headers["www-authenticate"]?.match(/scope="([^"]+)"/)?.[1] ?? "").split(" ").filter(Boolean);
const errorOf = (res: AgentResponse) => (res.json as { error?: string } | undefined)?.error;

export class PoppyRuntime implements ToolRuntime {
    private company: Company;
    private session: CompanySession;
    private oauth: OAuthClient;
    private apiBase: string;
    private browser: () => MartaBrowser;
    private brandProfile: BrandProfile;
    private tokens: Tokens | undefined;

    private constructor(init: { company: Company; session: CompanySession; oauth: OAuthClient; apiBase: string; browser: () => MartaBrowser; profile: BrandProfile }) {
        this.company = init.company;
        this.session = init.session;
        this.oauth = init.oauth;
        this.apiBase = init.apiBase;
        this.browser = init.browser;
        this.brandProfile = init.profile;
    }

    // Discovery and trust (spec 3) happen here, in code; a Company that fails them never
    // reaches the engine.
    static async create(opts: { config: AppConfig; identity: AgentIdentity; brandId: string; http: AgentHttp; browser: () => MartaBrowser }): Promise<PoppyRuntime> {
        const brand = brandById(opts.config, opts.brandId);
        const company = await discover(opts.http, brand.domain);
        const session = new CompanySession(opts.identity, company, opts.http);
        const oauth = new OAuthClient(opts.identity, company, opts.http);
        const openapi = (company.document.apis ?? []).find((a: { type: string }) => a.type === "openapi");
        const desc = await opts.http.send("GET", openapi.url);
        const apiBase = (desc.json as { servers: { url: string }[] }).servers[0].url;
        const profile: BrandProfile = { name: brand.name, domain: company.domain };
        return new PoppyRuntime({ company, session, oauth, apiBase, browser: opts.browser, profile });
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
        return { granted: this.tokens.scopes };
    }

    async describeIrreversible(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        if (name === "checkout") return this.describeCheckout();
        if (name !== "avvia_reso") return { error: "Azione non prevista." };
        const found = await this.findItem(String(args.ordine), String(args.articolo));
        if ("error" in found) return found;
        const { order, item } = found;
        // Marta is not asked to confirm what the shop would refuse.
        if (item.status && item.status !== "delivered") return { error: notReturnable(item.name, order.orderId, item.status) };
        const price = item.price ? `Rimborso di ${item.price.amount} ${item.price.currency} sul metodo di pagamento originale. ` : "";
        return {
            summary: `Rendere «${item.name}${item.size ? ` (${sizeText(item.size)})` : ""}» dell'ordine #${order.orderId} del ${order.placedAt}. Motivo: «${String(args.motivo)}». ${price}${this.irreversibleNote("returns:create")}`.trim(),
        };
    }

    async execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        switch (name) {
            case "cerca_prodotti":
                return this.searchProducts(String(args.testo), args.taglia ? String(args.taglia) : undefined);
            case "aggiungi_al_carrello": {
                const sku = await this.resolveSku(String(args.prodotto));
                if (!sku) return { kind: "error", message: `Nessun prodotto trovato per «${String(args.prodotto)}».` };
                const res = await this.session.send("POST", `${this.apiBase}/cart/items`, { json: { sku: sku.sku, ...(args.taglia ? { size: sizeCode(String(args.taglia)) } : {}), quantity: Number(args.quantita ?? 1) } });
                if (res.status === 400) return { kind: "error", message: `Per «${sku.name}» serve una taglia valida.` };
                return this.outcome(name, res, (b: Cart) => this.cart(b), (b: Cart) => cartCard(b, this.origin, sizeText));
            }
            case "vedi_carrello": {
                const res = await this.session.send("GET", `${this.apiBase}/cart`);
                return this.outcome(name, res, (b: Cart) => this.cart(b), (b: Cart) => cartCard(b, this.origin, sizeText));
            }
            case "checkout": {
                const res = await this.withRefresh(() => this.session.send("POST", `${this.apiBase}/checkout`, { json: {}, headers: { "idempotency-key": randomUUID() }, timeoutMs: 20000 }));
                return this.outcome(name, res, (b: any) => ({ order_id: b.order_id, status: b.status, ...this.cart(b), shipping_address: b.shipping_address, payment: { method: b.payment?.method, simulated: b.payment?.simulated } }));
            }
            case "elenca_ordini": {
                const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders`));
                return this.outcome(name, res, (b: any) => ({ orders: (b.orders ?? []).map((o: Order) => this.order(o)) }), (b: any) => ordersCard(b.orders ?? [], this.origin, sizeText, statusIt));
            }
            case "dettaglio_ordine": {
                const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders/${encodeURIComponent(String(args.numero))}`));
                return this.outcome(name, res, (b: Order) => this.order(b), (b: Order) => ordersCard([b], this.origin, sizeText, statusIt));
            }
            case "avvia_reso": {
                const found = await this.findItem(String(args.ordine), String(args.articolo));
                if ("error" in found) return { kind: "error", message: found.error };
                const res = await this.session.send("POST", `${this.apiBase}/orders/${encodeURIComponent(found.order.orderId)}/returns`, {
                    json: { item_id: found.item.itemId, reason: String(args.motivo) },
                    headers: { "idempotency-key": randomUUID() },
                    timeoutMs: 20000,
                });
                return this.outcome(name, res, (b: any) => ({ return_id: b.return_id, status: statusIt(b.status), refund: b.refund ? { amount: b.refund.amount, attempts: b.refund.attempts } : undefined, label: b.label ? { url: b.label.url } : undefined }));
            }
            default:
                return { kind: "error", message: `Strumento non previsto: ${name}.` };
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
        return { orderId: o.orderId, placedAt: o.placedAt, status: statusIt(o.status), items: (o.items ?? []).map((i) => ({ name: i.name, size: sizeText(i.size), price: i.price, status: statusIt(i.status) })) };
    }

    // A challenge from the Company becomes a consent request; other failures become short errors.
    // `card`: what the panel draws for this result, from the same body (never from the model).
    private outcome(name: string, res: AgentResponse, shape: (body: any) => unknown, card?: (body: any) => Card): ToolOutcome {
        if (res.status === 200 || res.status === 201 || res.status === 202) return { kind: "ok", data: shape(res.json ?? {}), source: this.source(name), ...(card ? { card: card(res.json ?? {}) } : {}) };
        if (res.status === 401 || res.status === 403) {
            const scopes = challengeScopes(res);
            const needed = scopes.length ? scopes : (toolByName(name)?.scopes ?? []);
            const missing = needed.filter((s) => !this.grantedScopes().includes(s));
            if (errorOf(res) !== "invalid_session" && needed.length) return { kind: "consent", scopes: missing.length ? missing : needed, reason: "Il negozio chiede il permesso di Marta per questa informazione." };
        }
        if (res.status === 404) return { kind: "error", message: "Il negozio non l'ha trovato." };
        return { kind: "error", message: companyError(res) };
    }

    // An expired or revoked access token: renew once with the refresh token, then ask the Company again.
    private async withRefresh(send: () => Promise<AgentResponse>): Promise<AgentResponse> {
        const res = await send();
        if (res.status !== 401 || !/invalid_token/.test(res.headers["www-authenticate"] ?? "") || !this.tokens?.refreshToken) return res;
        try {
            this.tokens = await this.oauth.refresh(this.tokens.refreshToken);
            this.session.accessToken = this.tokens.accessToken;
        } catch {
            this.tokens = undefined;
            this.session.accessToken = undefined;
            return res;
        }
        return send();
    }

    private async resolveSku(product: string): Promise<{ sku: string; name: string } | undefined> {
        const res = await this.session.send("GET", `${this.apiBase}/products?q=${encodeURIComponent(product)}`);
        const list = ((res.json as any)?.products ?? res.json ?? []) as { sku: string; name: string }[];
        if (!Array.isArray(list)) return undefined;
        const wanted = product.trim().toLowerCase();
        return list.find((p) => p.name.toLowerCase() === wanted) ?? list.find((p) => p.sku.toLowerCase() === wanted) ?? list[0];
    }

    private async findItem(orderId: string, article: string): Promise<{ order: Order; item: Item } | { error: string }> {
        const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders/${encodeURIComponent(orderId)}`));
        if (res.status !== 200) return { error: res.status === 404 ? `L'ordine #${orderId} non esiste.` : `Non riesco a leggere l'ordine #${orderId}.` };
        const order = res.json as Order;
        const words = article.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const item = order.items.find((i) => i.itemId === article) ?? order.items.find((i) => words.some((w) => i.name.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 1)))));
        if (!item) return { error: `Nell'ordine #${orderId} non trovo «${article}». Articoli: ${order.items.map((i) => i.name).join(", ")}.` };
        return { order, item };
    }

    private cart(c: Cart) {
        return { items: (c.items ?? []).map((i) => ({ name: i.name, size: sizeText(i.size), quantity: i.quantity, price: i.price })), total: c.total };
    }

    // The Company's own words on an irreversible scope, from poppy.json.
    private irreversibleNote(scope: string): string {
        return this.company.document.auth?.scope_hints?.[scope]?.changes === "irreversible" ? "Il negozio indica che non si può annullare." : "";
    }

    // The catalogue answer: products with sizes, and stock for the first one (in a size, if asked).
    private async searchProducts(text: string, size: string | undefined): Promise<ToolOutcome> {
        const res = await this.session.send("GET", `${this.apiBase}/products?q=${encodeURIComponent(text)}`);
        if (res.status !== 200) return this.outcome("cerca_prodotti", res, () => undefined);
        const raw = ((res.json as any)?.products ?? []) as any[];
        const products = raw.map((p) => ({ name: p.name, sku: p.sku, price: p.price, sizes: (p.sizes ?? []).map(sizeText), category: p.category, description: p.description }));
        if (!products.length) return { kind: "ok", data: { products }, source: this.source("cerca_prodotti") };
        const card = productsCard(raw, this.origin, sizeText);
        const first = products[0];
        const qs = size ? `?size=${encodeURIComponent(sizeCode(size))}` : "";
        const stock = await this.session.send("GET", `${this.apiBase}/products/${encodeURIComponent(first.sku)}/availability${qs}`);
        const locations = stock.status === 200 ? (((stock.json as any)?.locations ?? []) as any[]).map((l) => ({ name: l.name, type: l.type, quantity: l.quantity })) : undefined;
        return { kind: "ok", data: { products, availability: locations ? { sku: first.sku, name: first.name, size: size ? sizeText(sizeCode(size)) : null, locations } : undefined }, source: this.source("cerca_prodotti"), card };
    }

    // The checkout summary Marta confirms: written here from the Company's preview, never by the engine.
    private async describeCheckout(): Promise<{ summary: string } | { error: string }> {
        const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/checkout`));
        if (res.status !== 200) return { error: `Non riesco a preparare il riepilogo dell'acquisto (${res.status}).` };
        const p = res.json as Cart & { shipping_address: string; payment_method: string };
        if (!p.items?.length) return { error: "Il carrello è vuoto: aggiungi prima un articolo." };
        const items = p.items.map((i) => `${i.name} (${sizeText(i.size)}) × ${i.quantity}, ${i.price.amount * i.quantity} ${i.price.currency}`).join("; ");
        return { summary: `Acquistare: ${items}. Totale ${p.total.amount} ${p.total.currency}. Spedizione a: ${p.shipping_address}. Pagamento: ${p.payment_method}. ${this.irreversibleNote("orders:create")}`.trim() };
    }
}
