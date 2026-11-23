// The Company Agent behind the conversation endpoint. Deterministic rules, behind a port so a model
// can replace it. Its replies are Company content (10.1); it acts only within the token's scopes
// (8.11) and asks for sign-in with an authorization event when it needs more.
import type { AuditPort } from "../../shared/audit.ts";
import type { ServicesPort, CallContext } from "../services.ts";
import type { ReturnOrchestrator } from "../orchestrator.ts";
import { companyMessageId, type Conversation, type ConversationStore, type Message } from "./store.ts";

export type TurnContext = { call: CallContext; requestId: string };

export interface CompanyAgent {
    reply(c: Conversation, message: Message, turn: TurnContext): Promise<void>;
}

type Product = { sku: string; name: string; sizes: string[] };
type Availability = { locations: { name: string; quantity: number }[] };
type Order = { orderId: string; placedAt: string; status: string; items: { itemId: string; name: string; size: string; status: string }[] };

export class RuleBasedAgent implements CompanyAgent {
    private store: ConversationStore;
    private services: ServicesPort;
    private orchestrator: ReturnOrchestrator;
    private audit: AuditPort;
    private author = { type: "agent" as const, id: "aut_aurora_assistant", name: "Assistente Aurora" };

    constructor(store: ConversationStore, services: ServicesPort, orchestrator: ReturnOrchestrator, audit: AuditPort) {
        this.store = store;
        this.services = services;
        this.orchestrator = orchestrator;
        this.audit = audit;
    }

    private say(c: Conversation, turn: TurnContext, text: string, data?: Record<string, unknown>): void {
        this.store.add(c, { type: "message", message: { id: companyMessageId(c), role: "company", author: this.author, as_of_request: turn.requestId, text, ...(data ? { data } : {}) } });
    }

    // 8.11: the same event whether or not the request had an access token.
    private needs(c: Conversation, turn: TurnContext, scopes: string[], why: string): boolean {
        const missing = !turn.call.accountId || scopes.some((s) => !turn.call.scopes.includes(s));
        if (!missing) return false;
        this.store.add(c, { type: "authorization", error: "insufficient_scope", scope: scopes.join(" ") });
        this.say(c, turn, `Per ${why} mi serve l'accesso al tuo account con: ${scopes.join(", ")}.`);
        this.audit.emit({ action: "conversation.authorization", outcome: "denied", sid: turn.call.sid, clientId: turn.call.clientId, detail: `scope necessari: ${scopes.join(" ")}` });
        return true;
    }

    async reply(c: Conversation, message: Message, turn: TurnContext): Promise<void> {
        const text = (message.text ?? "").toLowerCase();
        if (!text) return; // context-only updates need no reply
        try {
            if (/\b(rend|reso|restitu)/.test(text)) return await this.returns(c, turn, text);
            if (/ordin/.test(text)) return await this.orders(c, turn, text);
            if (/disponib|taglia|c'è|avete/.test(text)) return await this.availability(c, turn, text);
            if (/operator|persona|umano/.test(text)) {
                this.say(c, turn, "Posso passarti a un operatore: usa la richiesta di passaggio a persona.");
                return;
            }
            this.say(c, turn, "Posso aiutarti con disponibilità dei prodotti, ordini e resi.");
        } catch (e) {
            this.say(c, turn, "Non riesco a completare la richiesta in questo momento. Riprova tra poco.");
            this.audit.emit({ action: "conversation.reply", outcome: "error", sid: turn.call.sid, detail: (e as Error).message });
        }
    }

    private async availability(c: Conversation, turn: TurnContext, text: string): Promise<void> {
        const words = text.split(/[^a-zàèéìòù0-9]+/).filter((w) => w.length > 3);
        const query = words.find((w) => !/disponib|taglia|avete|giacca|negozi/.test(w)) ?? "";
        const { products } = await this.services.call<{ products: Product[] }>("catalog", "GET", `/products?q=${encodeURIComponent(query)}`, turn.call);
        const product = products.find((p) => /insulated|imbott/.test(text) === /insulated/i.test(p.name)) ?? products[0];
        if (!product) return this.say(c, turn, "Non trovo quel prodotto nel catalogo.");
        const size = product.sizes.find((s) => new RegExp(`\\b${s.toLowerCase()}\\b`).test(text.replace("taglia", "")));
        const av = await this.services.call<Availability>("inventory", "GET", `/availability/${product.sku}${size ? `?size=${size}` : ""}`, turn.call);
        const where = av.locations.filter((l) => l.quantity > 0).map((l) => `${l.name} (${l.quantity})`);
        this.say(
            c,
            turn,
            where.length ? `${product.name}${size ? ` taglia ${size}` : ""}: disponibile in ${where.join(", ")}.` : `${product.name}${size ? ` taglia ${size}` : ""} al momento non è disponibile.`,
            { sku: product.sku, size: size ?? null, locations: av.locations },
        );
    }

    private async orders(c: Conversation, turn: TurnContext, text: string): Promise<void> {
        if (this.needs(c, turn, ["orders:read"], "vedere i tuoi ordini")) return;
        const id = text.match(/#?\b(\d{4})\b/)?.[1];
        if (id) {
            const o = await this.services.call<Order>("orders", "GET", `/orders/${id}`, turn.call);
            return this.say(c, turn, `L'ordine #${o.orderId} del ${o.placedAt} è ${o.status === "delivered" ? "consegnato" : o.status}: ${o.items.map((i) => `${i.name} (${i.size})`).join(", ")}.`, { order_id: o.orderId, status: o.status });
        }
        const { orders } = await this.services.call<{ orders: Order[] }>("orders", "GET", "/orders", turn.call);
        this.say(c, turn, `Hai ${orders.length} ordini: ${orders.map((o) => `#${o.orderId}`).join(", ")}.`);
    }

    private async returns(c: Conversation, turn: TurnContext, text: string): Promise<void> {
        if (this.needs(c, turn, ["orders:read", "returns:create"], "aprire un reso")) return;
        const id = text.match(/#?\b(\d{4})\b/)?.[1];
        if (!id) return this.say(c, turn, "Di quale ordine? Indicami il numero, per esempio #1042.");
        const order = await this.services.call<Order>("orders", "GET", `/orders/${id}`, turn.call);
        const item = order.items.find((i) => text.includes(i.name.split(" ")[0].toLowerCase())) ?? (order.items.length === 1 ? order.items[0] : undefined);
        if (!item) return this.say(c, turn, `Quale articolo dell'ordine #${id}? ${order.items.map((i) => i.name).join(", ")}.`);
        // The conversation's request ID makes the return idempotent (8.3).
        const r = await this.orchestrator.returnItem(turn.call, { orderId: id, itemId: item.itemId, reason: "Richiesto in chat" }, `${turn.call.accountId}:${c.id}:${turn.requestId}`);
        this.say(
            c,
            turn,
            r.status === "completed"
                ? `Reso ${r.return_id} aperto per ${item.name}: rimborso di ${r.refund!.amount} ${r.refund!.currency} avviato, etichetta ${r.label!.carrier} pronta.`
                : `Reso ${r.return_id} aperto per ${item.name}; il rimborso è in attesa di conferma.`,
            { return_id: r.return_id, status: r.status, refund_id: r.refund?.refund_id ?? null, label_url: r.label?.url ?? null },
        );
    }
}
