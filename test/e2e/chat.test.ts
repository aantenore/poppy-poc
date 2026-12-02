// The four demo paths through the agents' control API, as the panel does, with the rule engine:
// catalogue, cart and checkout, order history, return. Needs the running stack (make up).
// It runs in its own panel run (client "e2e") but resets the shop's data first: don't run it
// while someone is using the panel.
import { beforeAll, describe, expect, it } from "vitest";

const CONTROL = process.env.CONTROL_URL ?? "http://localhost:8088";

type Reply = { reply?: string; error?: string; pause?: { id: string; kind: "consent" | "confirm"; scopes?: string[]; summary?: string }; calls: { method: string; url: string; status: number | "error" }[] };

async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${CONTROL}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-panel-client": "e2e" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
}

// Marta writes, then says yes to every card; returns the cards seen, the shop's API calls and the answer.
async function say(text: string) {
    let r = await post<Reply>("/api/chat/message", { text });
    const pauses: string[] = [];
    const api: string[] = [];
    const record = (x: Reply) => api.push(...x.calls.filter((c) => c.url.includes("/api/v1/")).map((c) => `${c.method} ${new URL(c.url).pathname} ${c.status}`));
    record(r);
    while (r.pause) {
        pauses.push(r.pause.kind === "consent" ? `consent:${r.pause.scopes?.join(" ")}` : "confirm");
        r = await post<Reply>("/api/chat/resolve", { pauseId: r.pause.id, approve: true });
        record(r);
    }
    return { pauses, api, reply: r.reply ?? r.error ?? "" };
}

describe("the four demo paths", () => {
    beforeAll(async () => {
        await post("/api/reset", {});
        await post("/api/chat/restart", { brain: "rules" });
    });

    it("catalogue: products, sizes and stock without signing in", async () => {
        const r = await say("Search for a jacket");
        expect(r.pauses).toEqual([]);
        expect(r.api).toEqual(["GET /api/v1/products 200", "GET /api/v1/products/OUT-JKT-STORM/availability 200"]);
        expect(r.reply).toMatch(/^Stormline Jacket: 189 EUR, sizes S, M, L, XL\. Stormline Insulated Jacket: 259 EUR, sizes S, M, L, XL\. Stormline/);
    });

    it("cart: add and view without signing in", async () => {
        expect((await say("Add the jacket in size M to the cart")).api).toContain("POST /api/v1/cart/items 201");
        const r = await say("Show me the cart");
        expect(r.pauses).toEqual([]);
        expect(r.reply).toMatch(/Stormline Jacket \(M\) × 1\. Total 189 EUR/);
    });

    it("checkout: consent for orders:create, confirmation, then a new order", async () => {
        const r = await say("Proceed to checkout");
        expect(r.pauses).toEqual(["consent:orders:create", "confirm"]);
        expect(r.api).toContain("POST /api/v1/checkout 201");
        expect(r.reply).toMatch(/order #1043 created/);
    });

    it("order history: consent for orders:read, the new order is there", async () => {
        const r = await say("Show me my orders");
        expect(r.pauses).toEqual(["consent:orders:read"]);
        expect(r.reply).toMatch(/#1043/);
    });

    it("return: consent for returns:create, confirmation, then the return", async () => {
        const r = await say("I want to return the jacket from order 1042");
        expect(r.pauses).toEqual(["consent:returns:create", "confirm"]);
        expect(r.api).toContain("POST /api/v1/orders/1042/returns 201");
        expect(r.reply).toMatch(/return RET-1 requested, awaiting pickup/);
    });

    it("anything else: the fixed answer, no call to the shop", async () => {
        const r = await say("Can I pay with a gift card?");
        expect(r.api).toEqual([]);
        expect(r.reply).toBe("I can help with the catalog, cart and purchase, orders and returns.");
    });
});
