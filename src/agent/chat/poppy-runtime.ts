// The chat's tools, implemented with the Personal Agent's Poppy clients. Discovery and the trust
// check (S1) run in code when the chat starts; credentials stay in this object and never reach
// the engine: results are reduced to domain fields first.
import { randomUUID } from "node:crypto";
import type { AppConfig } from "../../shared/config.ts";
import { brandById } from "../../shared/config.ts";
import type { MartaBrowser } from "../browser.ts";
import { ConversationClient, type Event } from "../conversation-client.ts";
import { discover, type Company } from "../discovery.ts";
import type { AgentHttp, AgentResponse } from "../http.ts";
import type { AgentIdentity } from "../identity.ts";
import { OAuthClient, type Tokens } from "../oauth.ts";
import { CompanySession, McpClient } from "../poppy-client.ts";
import type { BrandProfile } from "./brain.ts";
import type { ToolOutcome, ToolRuntime } from "./agent.ts";
import { toolByName } from "./tools.ts";

type Item = { itemId: string; name: string; size?: string; price?: { amount: number; currency: string }; status?: string };
type Order = { orderId: string; placedAt: string; status: string; items: Item[]; payment?: { method?: string } };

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
    private mcpToken: string | undefined;
    private chat: ConversationClient | undefined;

    private constructor(init: { company: Company; session: CompanySession; oauth: OAuthClient; apiBase: string; browser: () => MartaBrowser; profile: BrandProfile }) {
        this.company = init.company;
        this.session = init.session;
        this.oauth = init.oauth;
        this.apiBase = init.apiBase;
        this.browser = init.browser;
        this.brandProfile = init.profile;
    }

    // Discovery and trust (spec 3, S1) happen here, in code; a Company that fails them never
    // reaches the engine.
    static async create(opts: { config: AppConfig; identity: AgentIdentity; brandId: string; http: AgentHttp; browser: () => MartaBrowser }): Promise<PoppyRuntime> {
        const brand = brandById(opts.config, opts.brandId);
        const company = await discover(opts.http, brand.domain);
        const session = new CompanySession(opts.identity, company, opts.http);
        const oauth = new OAuthClient(opts.identity, company, opts.http);
        const openapi = (company.document.apis ?? []).find((a: { type: string }) => a.type === "openapi");
        const desc = await opts.http.send("GET", openapi.url);
        const apiBase = (desc.json as { servers: { url: string }[] }).servers[0].url;
        const tasksUrl = company.document.tasks?.endpoint as string | undefined;
        const tasks = tasksUrl ? ((await session.send("GET", tasksUrl, { signedIn: false })).json as { excluded_tasks?: { task: string; alternative?: { instructions?: string } }[] }) : {};
        const profile: BrandProfile = {
            name: brand.name,
            domain: company.domain,
            excludedTasks: (tasks.excluded_tasks ?? []).map((t) => ({ task: t.task, alternative: t.alternative?.instructions })),
        };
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
        this.mcpToken = undefined;
        return { granted: this.tokens.scopes };
    }

    async describeIrreversible(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        if (name !== "avvia_reso") return { error: "Azione non prevista." };
        const found = await this.findItem(String(args.ordine), String(args.articolo));
        if ("error" in found) return found;
        const { order, item } = found;
        const hint = this.company.document.auth?.scope_hints?.["returns:create"]?.changes; // published by the Company in poppy.json
        const price = item.price ? `Rimborso di ${item.price.amount} ${item.price.currency} sul metodo di pagamento originale. ` : "";
        return {
            summary: `Rendere «${item.name}${item.size ? ` (${item.size})` : ""}» dell'ordine #${order.orderId} del ${order.placedAt}. Motivo: «${String(args.motivo)}». ${price}${hint === "irreversible" ? "Il negozio indica che non si può annullare." : ""}`.trim(),
        };
    }

    async execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        switch (name) {
            case "cerca_prodotti": {
                const res = await this.session.send("GET", `${this.apiBase}/products?q=${encodeURIComponent(String(args.testo))}`);
                return this.outcome(name, res, (b: any) => ({ products: (b.products ?? b ?? []).map((p: any) => ({ name: p.name, sku: p.sku, price: p.price, sizes: p.sizes, category: p.category, description: p.description })) }));
            }
            case "disponibilita": {
                const sku = await this.resolveSku(String(args.prodotto));
                if (!sku) return { kind: "error", message: `Nessun prodotto trovato per «${String(args.prodotto)}».` };
                const size = args.taglia ? `?size=${encodeURIComponent(String(args.taglia))}` : "";
                const res = await this.session.send("GET", `${this.apiBase}/products/${encodeURIComponent(sku.sku)}/availability${size}`);
                return this.outcome(name, res, (b: any) => ({ name: sku.name, sku: b.sku, size: b.size, locations: (b.locations ?? []).map((l: any) => ({ name: l.name, type: l.type, quantity: l.quantity })) }));
            }
            case "elenca_ordini": {
                const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders`));
                return this.outcome(name, res, (b: any) => ({ orders: (b.orders ?? []).map((o: Order) => this.order(o)) }));
            }
            case "dettaglio_ordine": {
                const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders/${encodeURIComponent(String(args.numero))}`));
                return this.outcome(name, res, (b: Order) => this.order(b));
            }
            case "punti_fedelta":
                return this.loyalty();
            case "avvia_reso": {
                const found = await this.findItem(String(args.ordine), String(args.articolo));
                if ("error" in found) return { kind: "error", message: found.error };
                const res = await this.session.send("POST", `${this.apiBase}/orders/${encodeURIComponent(found.order.orderId)}/returns`, {
                    json: { item_id: found.item.itemId, reason: String(args.motivo) },
                    headers: { "idempotency-key": randomUUID() },
                    timeoutMs: 20000,
                });
                return this.outcome(name, res, (b: any) => ({ return_id: b.return_id, status: b.status, refund: b.refund ? { amount: b.refund.amount, attempts: b.refund.attempts } : undefined, label: b.label ? { url: b.label.url } : undefined }));
            }
            case "chiedi_al_negozio":
                return this.converse(String(args.testo));
            case "parla_con_persona":
                return this.handoff(args.messaggio ? String(args.messaggio) : undefined);
            default:
                return { kind: "error", message: `Strumento non previsto: ${name}.` };
        }
    }

    // ---- helpers ---------------------------------------------------------------------------

    private source(name: string): string {
        return `${this.brandProfile.name} · ${name}`;
    }

    private order(o: Order) {
        return { orderId: o.orderId, placedAt: o.placedAt, status: o.status, items: (o.items ?? []).map((i) => ({ name: i.name, size: i.size, price: i.price, status: i.status })) };
    }

    // A challenge from the Company becomes a consent request; other failures become short errors.
    private outcome(name: string, res: AgentResponse, shape: (body: any) => unknown): ToolOutcome {
        if (res.status === 200 || res.status === 201 || res.status === 202) return { kind: "ok", data: shape(res.json ?? {}), source: this.source(name) };
        if (res.status === 401 || res.status === 403) {
            const scopes = challengeScopes(res);
            const needed = scopes.length ? scopes : (toolByName(name)?.scopes ?? []);
            const missing = needed.filter((s) => !this.grantedScopes().includes(s));
            if (errorOf(res) !== "invalid_session" && needed.length) return { kind: "consent", scopes: missing.length ? missing : needed, reason: "Il negozio chiede il permesso di Marta per questa informazione." };
        }
        if (res.status === 404) return { kind: "error", message: "Il negozio non l'ha trovato." };
        return { kind: "error", message: `Il negozio ha risposto ${res.status}${errorOf(res) ? ` (${errorOf(res)})` : ""}.` };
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
        return list.find((p) => p.sku.toLowerCase() === product.toLowerCase()) ?? list[0];
    }

    private async findItem(orderId: string, article: string): Promise<{ order: Order; item: Item } | { error: string }> {
        const res = await this.withRefresh(() => this.session.send("GET", `${this.apiBase}/orders/${encodeURIComponent(orderId)}`));
        if (res.status !== 200) return { error: res.status === 404 ? `L'ordine #${orderId} non esiste.` : `Non riesco a leggere l'ordine #${orderId} (${res.status}).` };
        const order = res.json as Order;
        const words = article.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const item = order.items.find((i) => i.itemId === article) ?? order.items.find((i) => words.some((w) => i.name.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 1)))));
        if (!item) return { error: `Nell'ordine #${orderId} non trovo «${article}». Articoli: ${order.items.map((i) => i.name).join(", ")}.` };
        return { order, item };
    }

    // Loyalty goes through the MCP server, with a token bound to that resource (4.5).
    private async loyalty(): Promise<ToolOutcome> {
        const mcpUrl = (this.company.document.apis as { type: string; url: string }[]).find((a) => a.type === "mcp")?.url;
        if (!mcpUrl) return { kind: "error", message: "Il negozio non offre il server MCP." };
        const apiToken = this.session.accessToken;
        try {
            if (this.tokens && !this.mcpToken) this.mcpToken = (await this.oauth.refresh(this.tokens.refreshToken, { resource: mcpUrl })).accessToken;
            this.session.accessToken = this.mcpToken;
            const mcp = new McpClient(this.session, mcpUrl);
            await mcp.initialize();
            const { res, result } = await mcp.callTool("get_loyalty_points", {});
            if (res.status !== 200) return this.outcome("punti_fedelta", res, () => undefined);
            const r = result as { balance?: number; currency?: string } | undefined;
            return { kind: "ok", data: { balance: r?.balance, currency: r?.currency }, source: this.source("punti_fedelta (MCP)") };
        } finally {
            this.session.accessToken = apiToken;
        }
    }

    private conversation(): ConversationClient {
        if (!this.chat) {
            const endpoint = this.company.document.agent?.protocols?.find((p: { type: string }) => p.type === "poppy")?.endpoint;
            if (!endpoint) throw new Error("il negozio non offre conversazioni");
            this.chat = new ConversationClient(this.session, endpoint);
        }
        return this.chat;
    }

    private messages(events: Event[]) {
        return events
            .filter((e) => e.type === "message" && e.message?.role === "company")
            .map((e) => ({ autore: `${e.message!.author.name ?? "Negozio"} (${e.message!.author.type === "human" ? "persona" : "AI"})`, testo: e.message!.text ?? "" }));
    }

    private async converse(text: string): Promise<ToolOutcome> {
        const chat = this.conversation();
        const res = chat.id ? await chat.send(text) : await chat.start(text);
        if (res.status >= 400) return this.outcome("chiedi_al_negozio", res, () => undefined);
        const fresh = await chat.readUntil();
        const auth = fresh.find((e) => e.type === "authorization" && e.scope);
        if (auth) return { kind: "consent", scopes: auth.scope!.split(" ").filter(Boolean), reason: "L'assistente del negozio chiede il permesso di Marta per rispondere." };
        return { kind: "ok", data: { messaggi: this.messages(fresh), stato: { risponde: chat.state.responder === "human" ? "persona" : "assistente AI" } }, source: this.source("conversazione") };
    }

    private async handoff(message: string | undefined): Promise<ToolOutcome> {
        const chat = this.conversation();
        if (!chat.id) {
            await chat.start(message ?? "Vorrei parlare con una persona del servizio clienti.");
            await chat.readUntil();
        }
        const res = await chat.action("handoff");
        if (res.status >= 400) return this.outcome("parla_con_persona", res, () => undefined);
        const fresh = await chat.readUntil((c) => c.state.responder === "human" || c.state.handoff === "none", 6);
        if (chat.state.responder !== "human") return { kind: "error", message: "Nessuna persona disponibile in questo momento." };
        return { kind: "ok", data: { messaggi: this.messages(fresh), stato: { risponde: "persona" } }, source: this.source("conversazione") };
    }
}
