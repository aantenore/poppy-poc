import { afterEach, describe, expect, it } from "vitest";
import { auditRoutes } from "../../src/services/audit.ts";
import { contactCenterRoutes } from "../../src/services/contact-center.ts";
import { inventoryRoutes } from "../../src/services/inventory.ts";
import { loyaltyRoutes } from "../../src/services/loyalty.ts";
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

describe("orders", () => {
    it("lists orders for account and brand, 404 on other brand", async () => {
        const { app } = await make("orders", ordersRoutes);
        const list = (await app.inject({ url: "/orders" })).json();
        expect(list.orders.map((o: { orderId: string }) => o.orderId).sort()).toEqual(["1038", "1042"]);
        expect((await app.inject({ url: "/orders/1043" })).statusCode).toBe(404);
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

    it("patches, lists and enforces scopes", async () => {
        const h = await make("returns", returnsRoutes);
        await h.app.inject({ method: "POST", url: "/returns", payload: body });
        const p = await h.app.inject({ method: "PATCH", url: "/returns/RET-1", payload: { status: "refunded", refundId: "RF-1" } });
        expect(p.json()).toMatchObject({ status: "refunded", refundId: "RF-1" });
        expect((await h.app.inject({ method: "PATCH", url: "/returns/RET-9", payload: { status: "x" } })).statusCode).toBe(404);
        expect((await h.app.inject({ url: "/returns" })).json().returns).toHaveLength(1);
        h.ctx.current = { ...marta, scopes: ["orders:read"] };
        expect((await h.app.inject({ method: "POST", url: "/returns", payload: body })).statusCode).toBe(403);
    });
});

describe("payments", () => {
    const refund = { orderId: "1042", returnId: "RET-1", amount: 189, currency: "EUR", idempotencyKey: "rf-1" };

    it("refunds once per key", async () => {
        const { app } = await make("payments", paymentsRoutes);
        const a = (await app.inject({ method: "POST", url: "/refunds", payload: refund })).json();
        const b = (await app.inject({ method: "POST", url: "/refunds", payload: refund })).json();
        expect(a).toEqual({ refundId: "RF-1", status: "succeeded", amount: 189, currency: "EUR" });
        expect(b).toEqual(a);
        expect((await app.inject({ method: "POST", url: "/refunds", payload: { ...refund, amount: 1 } })).statusCode).toBe(409);
        expect((await app.inject({ url: "/__refunds", headers: admin })).json().refunds).toHaveLength(1);
    });

    it("records the refund even when the response is delayed, and a retry does not double it", async () => {
        const { app } = await make("payments", paymentsRoutes, { delayMs: 60 });
        expect((await app.inject({ method: "POST", url: "/__faults", payload: { timeoutNext: 1 } })).statusCode).toBe(401);
        expect((await app.inject({ method: "POST", url: "/__faults", headers: admin, payload: { timeoutNext: 1 } })).statusCode).toBe(200);
        const t0 = Date.now();
        const first = await app.inject({ method: "POST", url: "/refunds", payload: refund });
        expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
        const t1 = Date.now();
        const retry = await app.inject({ method: "POST", url: "/refunds", payload: refund });
        expect(Date.now() - t1).toBeLessThan(50);
        expect(retry.json()).toEqual(first.json());
        expect((await app.inject({ url: "/__refunds", headers: admin })).json().refunds).toHaveLength(1);
    });

    it("denies refunds without returns:create", async () => {
        const h = await make("payments", paymentsRoutes);
        h.ctx.current = { ...marta, scopes: ["orders:read"] };
        expect((await h.app.inject({ method: "POST", url: "/refunds", payload: refund })).statusCode).toBe(403);
    });

    it("reset clears refunds", async () => {
        const { app } = await make("payments", paymentsRoutes);
        await app.inject({ method: "POST", url: "/refunds", payload: refund });
        expect((await app.inject({ method: "POST", url: "/__reset", headers: admin })).statusCode).toBe(200);
        expect((await app.inject({ url: "/__refunds", headers: admin })).json().refunds).toEqual([]);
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

describe("loyalty", () => {
    it("reads the balance per brand and adjusts idempotently", async () => {
        const h = await make("loyalty", loyaltyRoutes);
        expect((await h.app.inject({ url: "/points" })).json()).toEqual({ balance: 1250, currency: "punti" });
        const body = { orderId: "1042", returnId: "RET-1", points: -189, idempotencyKey: "a1" };
        const a = (await h.app.inject({ method: "POST", url: "/adjust", payload: body })).json();
        const b = (await h.app.inject({ method: "POST", url: "/adjust", payload: body })).json();
        expect(a).toEqual({ adjustmentId: "ADJ-1", balance: 1061 });
        expect(b).toEqual(a);
        expect((await h.app.inject({ method: "POST", url: "/adjust", payload: { ...body, points: 5 } })).statusCode).toBe(400);
        h.ctx.current = { ...marta, brand: "aurora-home" };
        expect((await h.app.inject({ url: "/points" })).json().balance).toBe(300);
        h.ctx.current = { ...marta, scopes: [] };
        expect((await h.app.inject({ url: "/points" })).statusCode).toBe(403);
    });
});

describe("shipping", () => {
    it("issues deterministic labels, idempotent per key", async () => {
        const { app } = await make("shipping", shippingRoutes);
        const body = { returnId: "RET-1", idempotencyKey: "l1" };
        const a = (await app.inject({ method: "POST", url: "/labels", payload: body })).json();
        expect(a).toEqual({ labelId: "LBL-1", carrier: "Corriere Demo", trackingCode: "CD0000000001", url: "/resi/LBL-1.pdf" });
        expect((await app.inject({ method: "POST", url: "/labels", payload: body })).json()).toEqual(a);
        expect((await app.inject({ method: "POST", url: "/labels", payload: { ...body, returnId: "RET-2" } })).statusCode).toBe(409);
    });
});

describe("contact-center", () => {
    it("hands off, replies, and honors availability", async () => {
        const { app, ctx } = await make("contact-center", contactCenterRoutes);
        const h = (await app.inject({ method: "POST", url: "/handoffs", payload: { conversationId: "c1" } })).json();
        expect(h).toMatchObject({ handoffId: "HND-1", operator: { id: "op_giulia", name: "Giulia" } });
        const m = (await app.inject({ method: "POST", url: `/handoffs/${h.handoffId}/messages`, payload: { text: "Ciao" } })).json();
        expect(m.reply.author).toEqual({ type: "human", id: "op_giulia", name: "Giulia" });
        expect((await app.inject({ method: "POST", url: "/handoffs/HND-9/messages", payload: { text: "x" } })).statusCode).toBe(404);

        expect((await app.inject({ method: "POST", url: "/__availability", payload: { available: false } })).statusCode).toBe(401);
        await app.inject({ method: "POST", url: "/__availability", headers: admin, payload: { available: false } });
        const off = (await app.inject({ method: "POST", url: "/handoffs", payload: { conversationId: "c2" } })).json();
        expect(off.available).toBe(false);
        expect(off.reason).toBeTruthy();

        ctx.current = undefined;
        expect((await app.inject({ method: "POST", url: "/handoffs", payload: { conversationId: "c3" } })).statusCode).toBe(401);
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
