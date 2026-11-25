// Cards the panel draws from the shop's data: images only from the shop's own origin, buttons only
// where the action makes sense, and the cards come with the reply, never from the model's text.
import { describe, expect, it } from "vitest";
import { ChatAgent } from "../../src/agent/chat/agent.ts";
import { cartCard, ordersCard, productsCard, shopImage } from "../../src/agent/chat/cards.ts";
import { DEFAULT_LIMITS } from "../../src/agent/chat/eval-cases.ts";
import { FAKE_SHOP, FakeRuntime } from "../../src/agent/chat/fake-runtime.ts";
import { RulesBrain } from "../../src/agent/chat/rules-brain.ts";
import { sizeText } from "../../src/shared/sizes.ts";
import { statusIt } from "../../src/agent/chat/tools.ts";

const SHOP = "https://aurora-outdoor.localhost";

describe("shop images are untrusted content", () => {
    it("only https on the shop's origin, under /images/, no query", () => {
        expect(shopImage(`${SHOP}/images/storm.jpg`, SHOP)).toBe(`${SHOP}/images/storm.jpg`);
        for (const bad of ["http://aurora-outdoor.localhost/images/storm.jpg", "https://evil.test/images/storm.jpg", `${SHOP}/api/v1/orders`, `${SHOP}/images/../secrets.jpg`, `${SHOP}/images/storm.jpg?x=1`, "javascript:alert(1)", 42])
            expect(shopImage(bad, SHOP)).toBeUndefined();
    });
});

describe("card builders", () => {
    it("products with size codes and labels; cart lines; orders with Rendi only on delivered items", () => {
        const p = productsCard([{ sku: "OUT-PACK-30", name: "Zaino Trail 30", price: { amount: 99, currency: "EUR" }, sizes: ["U"], image: `${SHOP}/images/pack-30.jpg` }, { sku: "X", name: "<b>X</b>", price: { amount: 1, currency: "EUR" }, sizes: ["M"], image: "https://evil.test/x.jpg" }], SHOP, sizeText);
        expect(p.products[0]).toEqual({ sku: "OUT-PACK-30", name: "Zaino Trail 30", price: { amount: 99, currency: "EUR" }, sizes: [{ code: "U", label: "taglia unica" }], image: `${SHOP}/images/pack-30.jpg` });
        expect(p.products[1].image).toBeUndefined();
        expect(p.products[1].name).toBe("<b>X</b>"); // text; the panel shows it as text
        const c = cartCard({ items: [{ name: "Giacca", size: "M", quantity: 2, price: { amount: 189, currency: "EUR" } }], total: { amount: 378, currency: "EUR" } }, SHOP, sizeText);
        expect(c.items[0]).toMatchObject({ name: "Giacca", size: "M", quantity: 2 });
        const o = ordersCard([{ orderId: "1042", placedAt: "2026-11-02", status: "delivered", items: [{ name: "Giacca", size: "M", status: "delivered" }, { name: "Zaino", size: "U", status: "return_requested" }] }], SHOP, sizeText, statusIt);
        expect(o.orders[0].status).toBe("consegnato");
        expect(o.orders[0].items.map((i) => [i.size, i.returnable])).toEqual([["M", true], ["taglia unica", false]]);
    });
});

describe("cards come with the reply", () => {
    const agent = () => new ChatAgent({ brain: new RulesBrain(), runtime: new FakeRuntime(), limits: DEFAULT_LIMITS });

    it("search: product cards with photos from the shop; the model's data has no image URLs", async () => {
        const a = agent();
        const r = await a.send("Cerca una giacca");
        expect(r.cards?.[0].kind).toBe("products");
        const p = r.cards![0].kind === "products" ? r.cards![0].products : [];
        expect(p.map((x) => x.name)).toEqual(["Giacca Stormline", "Giacca Stormline Insulated"]);
        expect(p[0].image).toBe(`${FAKE_SHOP}/images/storm.jpg`);
    });

    it("a card's sentence works with the rule engine: the exact product, then cart and orders cards", async () => {
        const a = agent();
        const added = await a.send("Aggiungi Giacca Stormline Insulated taglia M al carrello");
        expect(added.reply).toMatch(/Giacca Stormline Insulated \(M\) × 1/);
        expect(added.cards?.[0]).toMatchObject({ kind: "cart", total: { amount: 259 } });
        let r = await a.send("Mostrami i miei ordini");
        r = await a.resolve(r.pause!.id, { approve: true });
        const orders = r.cards?.[0];
        expect(orders?.kind).toBe("orders");
        const returned = await a.send("Voglio rendere Zaino Trail 30 dell'ordine 1042");
        expect(returned.pause?.kind).toBe("consent");
    });
});
