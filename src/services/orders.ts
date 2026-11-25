// orders: orders and order items per account and brand, and the cart of each Poppy Session.
// The cart belongs to the Session (sid), not to an account: an anonymous visitor fills it like on
// the website; only the purchase (POST /orders) needs an account and orders:create.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { readSeed, type Account } from "../shared/seed.ts";
import { ServiceError, type RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

type Money = { amount: number; currency: string };
export type OrderItem = {
    itemId: string;
    sku: string;
    name: string;
    size: string;
    quantity: number;
    price: Money;
    status: string;
    warehouse: string;
    returnId?: string;
    image?: string;
};
export type Order = {
    orderId: string;
    accountId: string;
    brand: string;
    placedAt: string;
    status: string;
    items: OrderItem[];
    payment: { method: string; last4?: string; chargeId?: string };
    shippingAddress?: string;
};
export type CartItem = { sku: string; name: string; size: string; quantity: number; price: Money; image?: string };
export type Cart = { items: CartItem[]; total: Money };

const ReturnBody = z.object({ returnId: z.string().min(1) });
const Money = z.object({ amount: z.number().nonnegative(), currency: z.string().length(3) });
const CartItemBody = z.object({ sku: z.string().min(1), name: z.string().min(1), size: z.string().min(1), quantity: z.number().int().positive().max(10), price: Money, image: z.string().max(200).optional() });
const CreateOrderBody = z.object({
    items: z.array(CartItemBody).min(1),
    shippingAddress: z.string().min(1),
    paymentMethod: z.string().min(1),
    chargeId: z.string().min(1),
    idempotencyKey: z.string().min(1),
});
const WAREHOUSE = "MAG-VR"; // new orders ship from the central warehouse

export function cartOf(items: CartItem[]): Cart {
    const currency = items[0]?.price.currency ?? "EUR";
    return { items, total: { amount: items.reduce((n, i) => n + i.price.amount * i.quantity, 0), currency } };
}

export function ordersRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let orders: Order[] = [];
    let carts = new Map<string, CartItem[]>();
    let accounts: Account[] = [];
    const created = new IdempotencyStore();
    const reset = () => {
        orders = readSeed<{ orders: Order[] }>("orders").orders;
        accounts = readSeed<Account[]>("accounts");
        carts = new Map();
        created.clear();
    };
    reset();

    // The Session's cart in this brand; anonymous requests have a sid too.
    const cartKey = (req: FastifyRequest): string => {
        if (!req.internal.sid) throw new ServiceError(400, "session_required", "the cart belongs to a Poppy Session");
        return `${req.internal.brand}\u0000${req.internal.sid}`;
    };
    const nextOrderId = () => String(Math.max(0, ...orders.map((o) => Number(o.orderId) || 0)) + 1);

    const find = (req: FastifyRequest, id: string): Order => {
        const o = orders.find((x) => x.orderId === id && x.accountId === req.internal.accountId && x.brand === req.internal.brand);
        if (!o) throw new ServiceError(404, "not_found", "order not found");
        return o;
    };

    app.get("/orders", async (req) => {
        requireScope(req.internal, "orders:read");
        return { orders: orders.filter((o) => o.accountId === req.internal.accountId && o.brand === req.internal.brand) };
    });

    app.get("/orders/:id", async (req) => {
        requireScope(req.internal, "orders:read");
        return find(req, (req.params as { id: string }).id);
    });

    app.get("/cart", async (req) => cartOf(carts.get(cartKey(req)) ?? []));

    // Same product and size again: the quantity grows.
    app.post("/cart/items", async (req) => {
        const key = cartKey(req);
        const item = parseBody(CartItemBody, req.body);
        const items = carts.get(key) ?? [];
        const same = items.find((i) => i.sku === item.sku && i.size === item.size);
        if (same) same.quantity = Math.min(10, same.quantity + item.quantity);
        else items.push(item);
        carts.set(key, items);
        return cartOf(items);
    });

    app.delete("/cart", async (req) => {
        carts.delete(cartKey(req));
        return cartOf([]);
    });

    // What the account has on file for a purchase. Personal data: needs orders:create.
    app.get("/checkout-profile", async (req) => {
        requireScope(req.internal, "orders:create");
        const profile = accounts.find((a) => a.accountId === req.internal.accountId)?.checkout;
        if (!profile) throw new ServiceError(404, "not_found", "no saved address or payment method");
        return profile;
    });

    // The purchase: a new order for the account, paid by a charge already recorded. Same key, same order.
    app.post("/orders", async (req, reply) => {
        requireScope(req.internal, "orders:create");
        const body = parseBody(CreateOrderBody, req.body);
        const accountId = req.internal.accountId as string;
        const order = created.run(accountId, body.idempotencyKey, body, (): Order => {
            const orderId = nextOrderId();
            const o: Order = {
                orderId,
                accountId,
                brand: req.internal.brand,
                placedAt: new Date().toISOString().slice(0, 10),
                status: "confirmed",
                items: body.items.map((i, n) => ({ itemId: `itm_${orderId}_${n + 1}`, sku: i.sku, name: i.name, size: i.size, quantity: i.quantity, price: i.price, status: "confirmed", warehouse: WAREHOUSE, ...(i.image ? { image: i.image } : {}) })),
                payment: { method: body.paymentMethod, chargeId: body.chargeId },
                shippingAddress: body.shippingAddress,
            };
            orders.push(o);
            return o;
        });
        return reply.code(201).send(order);
    });

    app.post("/orders/:id/items/:itemId/return", async (req) => {
        requireScope(req.internal, "returns:create");
        const { id, itemId } = req.params as { id: string; itemId: string };
        const { returnId } = parseBody(ReturnBody, req.body);
        const order = find(req, id);
        const item = order.items.find((i) => i.itemId === itemId);
        if (!item) throw new ServiceError(404, "not_found", "item not found");
        if (item.returnId === returnId) return item; // same request again
        if (item.returnId || item.status !== "delivered") throw new ServiceError(409, "item_not_returnable", "item already returned or not delivered");
        item.status = "return_requested";
        item.returnId = returnId;
        return item;
    });
    return reset;
}
