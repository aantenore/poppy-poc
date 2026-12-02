// In-memory runtime with the seed data, for tests and offline evaluation: same contract as the
// Poppy runtime, no network. It records every action so a grader can check the tool trace.
import { readFileSync } from "node:fs";
import type { BrandProfile } from "./brain.ts";
import type { ToolOutcome, ToolRuntime } from "./agent.ts";
import { LABEL_IN_CARD, notReturnable, statusLabel, toolByName } from "./tools.ts";
import { cartCard, labelCard, ordersCard, productsCard } from "./cards.ts";
import { sizeCode, sizeText } from "../../shared/sizes.ts";

const seed = (f: string) => JSON.parse(readFileSync(new URL(`../../../data/seed/${f}`, import.meta.url), "utf8"));

// The shop's origin as the gateway reports it in image URLs.
export const FAKE_SHOP = "https://aurora-outdoor.localhost";

export class FakeRuntime implements ToolRuntime {
    readonly executed: string[] = [];
    readonly returns: { order: string; item: string }[] = [];
    readonly purchases: string[] = [];
    private cartItems: { name: string; sku: string; size: string; quantity: number; price: { amount: number; currency: string }; image?: string }[] = [];
    readonly signIns: string[][] = [];
    private granted = new Set<string>();
    // What Marta approves on the Company's page; by default everything asked.
    approve: (scopes: string[]) => string[] = (s) => s;
    // Extra fields mixed into every result (tests use it to plant credentials).
    extra: Record<string, unknown> = {};
    // Images as the gateway serves them: absolute, on the shop's origin.
    private products = (seed("catalog.json") as any[]).filter((p) => p.brand === "aurora-outdoor").map((p) => ({ ...p, image: p.image ? `${FAKE_SHOP}/${p.image}` : undefined }));
    private orders = ((seed("orders.json") as { orders: any[] }).orders ?? []).filter((o) => o.brand === "aurora-outdoor");

    profile(): BrandProfile {
        return { name: "Aurora Outdoor", domain: "aurora-outdoor.localhost" };
    }

    grantedScopes(): string[] {
        return [...this.granted];
    }

    async signIn(scopes: string[]): Promise<{ granted: string[] }> {
        this.signIns.push(scopes);
        for (const s of this.approve(scopes)) this.granted.add(s);
        return { granted: this.grantedScopes() };
    }

    private order(n: string) {
        return this.orders.find((o) => o.orderId === n);
    }

    private item(n: string, article: string) {
        const words = article.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        return this.order(n)?.items.find((i: any) => words.some((w) => i.name.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 1)))));
    }

    private withCartCard(outcome: ToolOutcome): ToolOutcome {
        return outcome.kind === "ok" ? { ...outcome, card: cartCard({ items: this.cartItems, total: this.cart().total }, FAKE_SHOP, sizeText) } : outcome;
    }

    private withImages(o: any) {
        return { ...o, items: (o.items ?? []).map((i: any) => ({ ...i, image: i.image && !String(i.image).startsWith("https:") ? `${FAKE_SHOP}/${i.image}` : i.image })) };
    }

    private cart() {
        return { items: this.cartItems.map((i) => ({ ...i, size: sizeText(i.size) })), total: { amount: this.cartItems.reduce((n, i) => n + i.price.amount * i.quantity, 0), currency: "EUR" } };
    }

    async describeIrreversible(name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        if (name === "checkout") {
            if (!this.cartItems.length) return { error: "The cart is empty: add an item first." };
            const c = this.cart();
            return { summary: `Buy: ${c.items.map((i) => `${i.name} (${sizeText(i.size)}) × ${i.quantity}`).join("; ")}. Total ${c.total.amount} EUR. Ship to: Via Mazzini 12, Verona. Payment: saved method (simulated).` };
        }
        const item = this.item(String(args.order), String(args.item));
        if (!item) return { error: `I cannot find "${String(args.item)}" in order #${String(args.order)}.` };
        if (item.status !== "delivered") return { error: notReturnable(item.name, String(args.order), item.status) };
        return { summary: `Return "${item.name} (${sizeText(item.size)})" from order #${String(args.order)}. Reason: "${String(args.reason)}". Refund of ${item.price.amount} EUR.` };
    }

    async execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        this.executed.push(name);
        const missing = (toolByName(name)?.scopes ?? []).filter((s) => !this.granted.has(s));
        if (missing.length) return { kind: "consent", scopes: missing, reason: "The store asks for Marta's permission." };
        const ok = (data: Record<string, unknown>): ToolOutcome => ({ kind: "ok", data: { ...data, ...this.extra }, source: `Aurora Outdoor · ${name}` });
        const q = (s: unknown) => String(s ?? "").toLowerCase().slice(0, 5);
        switch (name) {
            case "search_products": {
                const products = this.products.filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(q(args.text)));
                const first = products[0];
                const card = productsCard(products, FAKE_SHOP, sizeText);
                return { ...ok({ ...(args.channel === "mcp" ? { channel: "MCP" } : {}), products: products.map((p) => ({ ...p, image: undefined, sizes: p.sizes.map(sizeText) })), availability: first ? { sku: first.sku, name: first.name, size: args.size ? sizeText(sizeCode(String(args.size))) : null, locations: [{ name: "Verona central warehouse", type: "warehouse", quantity: 12 }] } : undefined }), card } as ToolOutcome;
            }
            case "add_to_cart": {
                const wanted = String(args.product ?? "").toLowerCase();
                const p = this.products.find((x) => x.name.toLowerCase() === wanted) ?? this.products.find((x) => `${x.name} ${x.sku}`.toLowerCase().includes(q(args.product)));
                if (!p) return { kind: "error", message: "Product not found." };
                const size = args.size ? sizeCode(String(args.size)) : p.sizes.length === 1 ? p.sizes[0] : undefined;
                if (!size || !p.sizes.includes(size)) return { kind: "error", message: `"${p.name}" needs a valid size.` };
                this.cartItems.push({ name: p.name, sku: p.sku, size, quantity: Number(args.quantity ?? 1), price: p.price, image: p.image });
                return this.withCartCard(ok(this.cart()));
            }
            case "view_cart":
                return this.withCartCard(ok(this.cart()));
            case "checkout": {
                if (!this.cartItems.length) return { kind: "error", message: "The cart is empty: there is nothing to buy." };
                const orderId = String(1043 + this.purchases.length);
                const c = this.cart();
                this.purchases.push(orderId);
                this.orders.push({ orderId, placedAt: "2026-11-24", status: "confirmed", items: c.items });
                this.cartItems = [];
                return ok({ order_id: orderId, status: "confirmed", ...c, payment: { simulated: true } });
            }
            case "list_orders":
                return { ...ok({ orders: this.orders.map((o) => ({ orderId: o.orderId, placedAt: o.placedAt, status: statusLabel(o.status) })) }), card: ordersCard(this.orders.map((o) => this.withImages(o)), FAKE_SHOP, sizeText, statusLabel) } as ToolOutcome;
            case "order_details": {
                const o = this.order(String(args.number));
                return o ? ({ ...ok({ ...o, status: statusLabel(o.status) }), card: ordersCard([this.withImages(o)], FAKE_SHOP, sizeText, statusLabel) } as ToolOutcome) : { kind: "error", message: "The store could not find it." };
            }
            case "start_return": {
                const item = this.item(String(args.order), String(args.item));
                if (!item) return { kind: "error", message: "Item not found." };
                item.status = "return_requested";
                this.returns.push({ order: String(args.order), item: String(args.item) });
                const ret = { return_id: `RET-${this.returns.length}`, label: { url: `${FAKE_SHOP}/labels/${"r".repeat(21)}${this.returns.length}` } };
                return { ...ok({ return_id: ret.return_id, status: statusLabel("awaiting_pickup"), refund: { amount: 189 }, label: LABEL_IN_CARD }), card: labelCard(ret, FAKE_SHOP) } as ToolOutcome;
            }
            default:
                return { kind: "error", message: "Unexpected tool." };
        }
    }
}
