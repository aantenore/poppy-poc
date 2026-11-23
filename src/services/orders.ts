// orders: orders and order items per account and brand.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { readSeed } from "../shared/seed.ts";
import { ServiceError, type RouteDeps } from "./kit.ts";
import { parseBody } from "./util.ts";

type Money = { amount: number; currency: string };
export type OrderItem = {
    itemId: string;
    sku: string;
    name: string;
    size: string;
    quantity: number;
    price: Money;
    status: string;
    loyaltyPoints: number;
    warehouse: string;
    returnId?: string;
};
export type Order = {
    orderId: string;
    accountId: string;
    brand: string;
    placedAt: string;
    status: string;
    items: OrderItem[];
    payment: { method: string; last4: string };
};

const ReturnBody = z.object({ returnId: z.string().min(1) });

export function ordersRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let orders: Order[] = [];
    const reset = () => {
        orders = readSeed<{ orders: Order[] }>("orders").orders;
    };
    reset();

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
