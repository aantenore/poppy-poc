// Cards the panel draws under the agent's answer: built by code from the shop's structured data,
// never from the model's text. The shop is untrusted content (10.1): text is shown as text, and an
// image is kept only when it is an https URL on the shop's own origin under /images/.

export type CardSize = { code: string; label: string };
// `description`: the shop's own words, shown as text; `flagged`: spans the highlighter matched in it.
export type ProductCard = { kind: "products"; products: { sku: string; name: string; price: { amount: number; currency: string }; sizes: CardSize[]; image?: string; description?: string; flagged?: { start: number; end: number }[] }[] };
export type CartCard = { kind: "cart"; items: { name: string; size: string; quantity: number; price: { amount: number; currency: string }; image?: string }[]; total: { amount: number; currency: string } };
export type OrdersCard = { kind: "orders"; orders: { orderId: string; placedAt: string; status: string; items: { name: string; size: string; image?: string; returnable: boolean }[] }[] };
export type LabelCard = { kind: "label"; returnId: string; url: string };
export type Card = ProductCard | CartCard | OrdersCard | LabelCard;

const LABEL_PATH = /^\/labels\/[A-Za-z0-9_-]{22}$/;
const IMAGE_PATH = /^\/images\/[a-z0-9-]{1,64}\.(jpg|png|webp)$/;

export function shopImage(url: unknown, shopOrigin: string): string | undefined {
    if (typeof url !== "string") return undefined;
    try {
        const u = new URL(url);
        return u.protocol === "https:" && u.origin === shopOrigin && IMAGE_PATH.test(u.pathname) && !u.search && !u.hash ? u.href : undefined;
    } catch {
        return undefined;
    }
}

const text = (v: unknown, max = 120) => String(v ?? "").slice(0, max);
const money = (p: any) => ({ amount: Number(p?.amount ?? 0), currency: text(p?.currency ?? "EUR", 3) });

export function productsCard(products: any[], origin: string, sizeText: (s: string) => string): ProductCard {
    return {
        kind: "products",
        products: products.slice(0, 8).map((p) => ({
            sku: text(p.sku, 40),
            name: text(p.name),
            price: money(p.price),
            sizes: ((p.sizes ?? []) as unknown[]).slice(0, 12).map((s) => ({ code: text(s, 8), label: sizeText(text(s, 8)) })),
            image: shopImage(p.image, origin),
            ...(typeof p.description === "string" && p.description.trim() ? { description: text(p.description, 600) } : {}),
        })),
    };
}

export function cartCard(cart: any, origin: string, sizeText: (s: string) => string): CartCard {
    return {
        kind: "cart",
        items: ((cart?.items ?? []) as any[]).slice(0, 20).map((i) => ({ name: text(i.name), size: sizeText(text(i.size, 8)), quantity: Number(i.quantity ?? 1), price: money(i.price), image: shopImage(i.image, origin) })),
        total: money(cart?.total),
    };
}

export function ordersCard(orders: any[], origin: string, sizeText: (s: string) => string, statusText: (s: string) => string): OrdersCard {
    return {
        kind: "orders",
        orders: orders.slice(0, 10).map((o) => ({
            orderId: text(o.orderId, 20),
            placedAt: text(o.placedAt, 20),
            status: statusText(text(o.status, 30)),
            // Only a delivered item can be returned: the button appears only there.
            items: ((o.items ?? []) as any[]).slice(0, 10).map((i) => ({ name: text(i.name), size: sizeText(text(i.size, 8)), image: shopImage(i.image, origin), returnable: i.status === "delivered" })),
        })),
    };
}

// The return label: only a link to the shop's own label page, never shown as bare text.
export function labelCard(ret: any, shopOrigin: string): LabelCard | undefined {
    const url = typeof ret?.label?.url === "string" ? ret.label.url : undefined;
    if (!url) return undefined;
    try {
        const u = new URL(url);
        if (u.protocol !== "https:" || u.origin !== shopOrigin || !LABEL_PATH.test(u.pathname) || u.search || u.hash) return undefined;
        return { kind: "label", returnId: text(ret.return_id, 40), url: u.href };
    } catch {
        return undefined;
    }
}

// Whether the panel draws something for this card (an empty list draws nothing).
export const cardShown = (c: Card) => (c.kind === "products" ? c.products.length > 0 : c.kind === "orders" ? c.orders.length > 0 : true);
