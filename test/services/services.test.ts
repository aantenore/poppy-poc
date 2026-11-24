import { afterEach, describe, expect, it } from "vitest";
import { auditRoutes } from "../../src/services/audit.ts";
import { catalogRoutes } from "../../src/services/catalog.ts";
import { inventoryRoutes } from "../../src/services/inventory.ts";
import { ordersRoutes } from "../../src/services/orders.ts";
import { paymentsRoutes } from "../../src/services/payments.ts";
import { returnsRoutes } from "../../src/services/returns.ts";
import { shippingRoutes } from "../../src/services/shipping.ts";
import { ADMIN, harness, marta, type Harness } from "./helpers.ts";

const open: Harness[] = [];
async function make(...args: Parameters<typeof harness>): Promise<Harness> {
    const h = await harness(...args);
    open.push(h);
    return h;
}
afterEach(async () => {
    for (const h of open.splice(0)) await h.app.close();
});
const admin = { "x-admin-token": ADMIN };

describe("catalog", () => {
    it("searches by name and category, not by another product's description", async () => {
        const { app } = await make("catalog", catalogRoutes);
        const names = (await app.inject({ url: "/products?q=giacca" })).json().products.map((p: { name: string }) => p.name);
        expect(names).toEqual(["Giacca Stormline", "Giacca Stormline Insulated"]);
    });
});

describe("orders", () => {
    it("lists orders for account and brand, 404 on another brand", async () => {
        const h = await make("orders", ordersRoutes);
        const list = (await h.app.inject({ url: "/orders" })).json();
        expect(list.orders.map((o: { orderId: string }) => o.orderId).sort()).toEqual(["1038", "1042"]);
        h.ctx.current = { ...marta, brand: "another-brand" };
        expect((await h.app.inject({ url: "/orders/1042" })).statusCode).toBe(404);
    });

    it("denies without scope or account", async () => {
        const h = await make("orders", ordersRoutes);
        h.ctx.current = { ...marta, scopes: [] };
        const r = await h.app.inject({ url: "/orders" });
        expect(r.statusCode).toBe(403);
        expect(r.json().error).toBe("insufficient_scope");
        h.ctx.current = { ...marta, accountId: undefined };
        expect((await h.app.inject({ url: "/orders" })).statusCode).toBe(401);
        h.ctx.current = undefined;
        expect((await h.app.inject({ url: "/orders" })).statusCode).toBe(401);
        expect(h.audit.events.map((e) => e.outcome)).toEqual(["denied", "denied", "denied"]);
    });

    it("marks an item for return idempotently and refuses another returnId", async () => {
        const { app } = await make("orders", ordersRoutes);
        const url = "/orders/1042/items/itm_1042_1/return";
        const a = await app.inject({ method: "POST", url, payload: { returnId: "RET-1" } });
        expect(a.json().status).toBe("return_requested");
        expect((await app.inject({ method: "POST", url, payload: { returnId: "RET-1" } })).statusCode).toBe(200);
        const c = await app.inject({ method: "POST", url, payload: { returnId: "RET-2" } });
        expect(c.statusCode).toBe(409);
        expect(c.json().error).toBe("item_not_returnable");
    });

    const jacket = { sku: "OUT-JKT-STORM", name: "Giacca Stormline", size: "M", quantity: 1, price: { amount: 189, currency: "EUR" } };

    it("keeps one cart per Session, without an account", async () => {
        const h = await make("orders", ordersRoutes);
        h.ctx.current = { ...marta, accountId: undefined, scopes: [] }; // anonymous visitor
        await h.app.inject({ method: "POST", url: "/cart/items", payload: jacket });
        const cart = (await h.app.inject({ method: "POST", url: "/cart/items", payload: jacket })).json();
        expect(cart.items).toEqual([{ ...jacket, quantity: 2 }]);
        expect(cart.total).toEqual({ amount: 378, currency: "EUR" });
        h.ctx.current = { ...marta, sid: "sid_2" };
        expect((await h.app.inject({ url: "/cart" })).json().items).toEqual([]); // another Session
        h.ctx.current = { ...marta, sid: undefined };
        expect((await h.app.inject({ url: "/cart" })).statusCode).toBe(400);
    });

    it("creates an order from the cart once per key, with orders:create only", async () => {
        const h = await make("orders", ordersRoutes);
        const order = { items: [jacket], shippingAddress: "Via Mazzini 12", paymentMethod: "salvato", chargeId: "CH-1", idempotencyKey: "co-1" };
        h.ctx.current = { ...marta, scopes: ["orders:read"] };
        expect((await h.app.inject({ method: "POST", url: "/orders", payload: order })).statusCode).toBe(403);
        expect((await h.app.inject({ url: "/checkout-profile" })).statusCode).toBe(403);
        h.ctx.current = { ...marta, scopes: ["orders:read", "orders:create"] };
        expect((await h.app.inject({ url: "/checkout-profile" })).json().shippingAddress).toMatch(/Verona/);
        const a = await h.app.inject({ method: "POST", url: "/orders", payload: order });
        expect(a.statusCode).toBe(201);
        expect(a.json().orderId).toBe("1043");
        expect((await h.app.inject({ method: "POST", url: "/orders", payload: order })).json().orderId).toBe("1043");
        const list = (await h.app.inject({ url: "/orders" })).json().orders.map((o: { orderId: string }) => o.orderId);
        expect(list).toContain("1043");
        expect(list.filter((id: string) => id === "1043")).toHaveLength(1);
    });
});

describe("audit emission", () => {
    it("emits ok with identity from the context", async () => {
        const h = await make("orders", ordersRoutes);
        await h.app.inject({ url: "/orders" });
        expect(h.audit.events[0]).toMatchObject({ action: "GET /orders", outcome: "ok", sid: "sid_1", accountId: "acc_marta_rossi", requestId: "req_1" });
    });
});

describe("returns", () => {
    const body = { orderId: "1042", itemId: "itm_1042_1", reason: "taglia", idempotencyKey: "k1" };
    it("is idempotent and rejects key reuse with another body", async () => {
        const { app } = await make("returns", returnsRoutes);
        const a = (await app.inject({ method: "POST", url: "/returns", payload: body })).json();
        const b = (await app.inject({ method: "POST", url: "/returns", payload: body })).json();
        expect(a.returnId).toBe("RET-1");
        expect(b).toEqual(a);
        const c = await app.inject({ method: "POST", url: "/returns", payload: { ...body, reason: "altro" } });
        expect(c.statusCode).toBe(409);
        expect(c.json().error).toBe("idempotency_key_conflict");
    });

    it("patches and enforces scopes", async () => {
        const h = await make("returns", returnsRoutes);
        await h.app.inject({ method: "POST", url: "/returns", payload: body });
        const p = await h.app.inject({ method: "PATCH", url: "/returns/RET-1", payload: { status: "refunded", refundId: "RF-1" } });
        expect(p.json()).toMatchObject({ status: "refunded", refundId: "RF-1" });
        expect((await h.app.inject({ method: "PATCH", url: "/returns/RET-9", payload: { status: "x" } })).statusCode).toBe(404);
        h.ctx.current = { ...marta, scopes: ["orders:read"] };
        expect((await h.app.inject({ method: "POST", url: "/returns", payload: body })).statusCode).toBe(403);
    });
});

describe("payments", () => {
    const refund = { orderId: "1042", returnId: "RET-1", amount: 189, currency: "EUR", idempotencyKey: "rf-1" };

    it("charges once per key with orders:create, simulated", async () => {
        const h = await make("payments", paymentsRoutes);
        const charge = { amount: 189, currency: "EUR", idempotencyKey: "ch-1" };
        expect((await h.app.inject({ method: "POST", url: "/charges", payload: charge })).statusCode).toBe(403);
        h.ctx.current = { ...marta, scopes: ["orders:create"] };
        const a = (await h.app.inject({ method: "POST", url: "/charges", payload: charge })).json();
        expect(a).toEqual({ chargeId: "CH-1", status: "succeeded", amount: 189, currency: "EUR", simulated: true });
        expect((await h.app.inject({ method: "POST", url: "/charges", payload: charge })).json()).toEqual(a);
    });

    it("refunds once per key", async () => {
        const { app } = await make("payments", paymentsRoutes);
        const a = (await app.inject({ method: "POST", url: "/refunds", payload: refund })).json();
        const b = (await app.inject({ method: "POST", url: "/refunds", payload: refund })).json();
        expect(a).toEqual({ refundId: "RF-1", status: "succeeded", amount: 189, currency: "EUR" });
        expect(b).toEqual(a);
        expect((await app.inject({ method: "POST", url: "/refunds", payload: { ...refund, amount: 1 } })).statusCode).toBe(409);
    });

    it("denies refunds without returns:create", async () => {
        const h = await make("payments", paymentsRoutes);
        h.ctx.current = { ...marta, scopes: ["orders:read"] };
        expect((await h.app.inject({ method: "POST", url: "/refunds", payload: refund })).statusCode).toBe(403);
    });
});

describe("inventory restock", () => {
    const restock = { sku: "OUT-JKT-STORM", size: "M", location: "MAG-VR", quantity: 2, idempotencyKey: "r1" };
    const qty = async (app: Harness["app"]) =>
        (await app.inject({ url: "/availability/OUT-JKT-STORM?size=M" })).json().locations.find((l: { id: string }) => l.id === "MAG-VR").quantity;

    it("needs returns:create and does not double increment", async () => {
        const h = await make("inventory", inventoryRoutes);
        h.ctx.current = { ...marta, scopes: [] };
        expect((await h.app.inject({ method: "POST", url: "/restock", payload: restock })).statusCode).toBe(403);
        h.ctx.current = marta;
        await h.app.inject({ method: "POST", url: "/restock", payload: restock });
        await h.app.inject({ method: "POST", url: "/restock", payload: restock });
        expect(await qty(h.app)).toBe(14);
        expect((await h.app.inject({ method: "POST", url: "/restock", payload: { ...restock, quantity: 5 } })).statusCode).toBe(409);
    });
});

describe("shipping", () => {
    it("issues deterministic labels, idempotent per key", async () => {
        const { app } = await make("shipping", shippingRoutes);
        const body = { returnId: "RET-1", orderId: "1042", item: "Zaino Trail 30 (taglia unica)", idempotencyKey: "l1" };
        const a = (await app.inject({ method: "POST", url: "/labels", payload: body })).json();
        expect(a).toMatchObject({ labelId: "LBL-1", carrier: "Corriere Demo", trackingCode: "CD0000000001" });
        expect(a.url).toMatch(/^\/resi\/[A-Za-z0-9_-]{22}$/); // a random token, not the label number
        expect((await app.inject({ method: "POST", url: "/labels", payload: body })).json()).toEqual(a);
        expect((await app.inject({ method: "POST", url: "/labels", payload: { ...body, returnId: "RET-2" } })).statusCode).toBe(409);
    });

    it("shows a label it issued: return, order and item, nothing else", async () => {
        const { app } = await make("shipping", shippingRoutes);
        const { url } = (await app.inject({ method: "POST", url: "/labels", payload: { returnId: "RET-1", orderId: "1042", item: "Giacca Stormline (M)", idempotencyKey: "l1" } })).json();
        const shown = (await app.inject({ url: `/labels/${url.split("/").pop()}` })).json();
        expect(shown).toMatchObject({ labelId: "LBL-1", returnId: "RET-1", orderId: "1042", item: "Giacca Stormline (M)", trackingCode: "CD0000000001" });
        expect(shown.token).toBeUndefined();
        expect((await app.inject({ url: "/labels/LBL-1" })).statusCode).toBe(404); // the number is not the address
    });
});

describe("audit collector", () => {
    const ev = { at: "2026-11-23T10:00:00Z", component: "orders", action: "GET /orders", outcome: "ok", sid: "s1" };

    it("ingests with the admin token only, validates and filters", async () => {
        const { app, ctx } = await make("audit", auditRoutes, { authenticate: false });
        ctx.current = undefined; // no service token is needed
        expect((await app.inject({ method: "POST", url: "/events", payload: ev })).statusCode).toBe(401);
        expect((await app.inject({ method: "POST", url: "/events", headers: admin, payload: { ...ev, extra: 1 } })).statusCode).toBe(400);
        expect((await app.inject({ method: "POST", url: "/events", headers: admin, payload: { ...ev, outcome: "meh" } })).statusCode).toBe(400);
        expect((await app.inject({ method: "POST", url: "/events", headers: admin, payload: ev })).statusCode).toBe(202);
        await app.inject({ method: "POST", url: "/events", headers: admin, payload: { ...ev, sid: "s2", component: "login" } });
        expect((await app.inject({ url: "/events", headers: admin })).json().events).toHaveLength(2);
        expect((await app.inject({ url: "/events?sid=s2", headers: admin })).json().events).toHaveLength(1);
        expect((await app.inject({ url: "/events?component=orders", headers: admin })).json().events[0].sid).toBe("s1");
        expect((await app.inject({ url: "/events" })).statusCode).toBe(401);
        await app.inject({ method: "POST", url: "/__reset", headers: admin });
        expect((await app.inject({ url: "/events", headers: admin })).json().events).toEqual([]);
    });

    it("streams existing and new events over SSE", async () => {
        const { app } = await make("audit", auditRoutes, { authenticate: false });
        await app.inject({ method: "POST", url: "/events", headers: admin, payload: ev });
        await app.listen({ port: 0, host: "127.0.0.1" });
        const port = (app.server.address() as { port: number }).port;
        const ac = new AbortController();
        const res = await fetch(`http://127.0.0.1:${port}/stream`, { headers: admin, signal: ac.signal });
        expect(res.headers.get("content-type")).toContain("text/event-stream");
        await app.inject({ method: "POST", url: "/events", headers: admin, payload: { ...ev, sid: "s9" } });
        const reader = res.body!.getReader();
        let text = "";
        while (!text.includes('"s9"')) text += new TextDecoder().decode((await reader.read()).value);
        expect(text).toContain(`data: ${JSON.stringify(ev)}\n\n`);
        ac.abort();
    });
});
