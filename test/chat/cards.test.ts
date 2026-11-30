// Cards the panel draws from the shop's data: images only from the shop's own origin, buttons only
// where the action makes sense, and the cards come with the reply, never from the model's text.
import { describe, expect, it } from "vitest";
import { ChatAgent } from "../../src/agent/chat/agent.ts";
import { cartCard, labelCard, ordersCard, productsCard, shopImage } from "../../src/agent/chat/cards.ts";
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
        expect(added.reply).toBe("Aggiunto. Nel carrello 1 articolo, totale 259 EUR."); // the card shows the lines
        expect(added.cards?.[0]).toMatchObject({ kind: "cart", total: { amount: 259 } });
        let r = await a.send("Mostrami i miei ordini");
        r = await a.resolve(r.pause!.id, { approve: true });
        const orders = r.cards?.[0];
        expect(orders?.kind).toBe("orders");
        const returned = await a.send("Voglio rendere Zaino Trail 30 dell'ordine 1042");
        expect(returned.pause?.kind).toBe("consent");
    });
});

describe("short text when cards show the data", () => {
    const agent = () => new ChatAgent({ brain: new RulesBrain(), runtime: new FakeRuntime(), limits: DEFAULT_LIMITS });

    it("the result tells the engine the cards are visible; the answer does not list what they show", async () => {
        const a = agent();
        const r = await a.send("Cerca una giacca");
        expect(r.reply).toBe("Ecco 2 prodotti.");
        const tool = (a as unknown as { messages: { role: string; results?: { content: string }[] }[] }).messages.find((m) => m.role === "tool");
        expect(tool?.results?.[0].content).toMatch(/^<dati_negozio fonte="[^"]*" schede="visibili">/);
        const sized = await agent().send("La giacca c'è in taglia M?");
        expect(sized.reply).toMatch(/^Ecco 2 prodotti\. Giacca Stormline in taglia M: disponibile in /);
    });

    it("an empty card draws nothing: no mark, the full answer", async () => {
        const a = agent();
        const r = await a.send("Cerca un tend kayak volante");
        expect(r.reply).toBe("Non ho trovato prodotti con quel nome.");
        const tool = (a as unknown as { messages: { role: string; results?: { content: string }[] }[] }).messages.find((m) => m.role === "tool");
        expect(tool?.results?.[0].content).not.toMatch(/schede=/);
    });
});

describe("return in one step, label as a card", () => {
    it("a reason button's sentence goes straight to the confirmation, with Marta's reason", async () => {
        const runtime = new FakeRuntime();
        const a = new ChatAgent({ brain: new RulesBrain(), runtime, limits: DEFAULT_LIMITS });
        let r = await a.send("Rendi Zaino Trail 30 dell'ordine 1042, taglia sbagliata");
        r = await a.resolve(r.pause!.id, { approve: true }); // sign-in for returns
        expect(r.pause?.kind).toBe("confirm");
        const calls = (a as unknown as { messages: { role: string; toolCalls?: { args: Record<string, unknown> }[] }[] }).messages.flatMap((m) => m.toolCalls ?? []);
        expect(calls[0].args).toEqual({ ordine: "1042", articolo: "zaino trail 30", motivo: "taglia sbagliata" });
        r = await a.resolve(r.pause!.id, { approve: true });
        expect(r.reply).toMatch(/^Fatto: reso RET-1 .*L'etichetta per il ritiro è nella scheda sotto la risposta/);
        expect(r.reply).not.toMatch(/https?:/);
        expect(r.cards).toEqual([{ kind: "label", returnId: "RET-1", url: `${FAKE_SHOP}/resi/rrrrrrrrrrrrrrrrrrrrr1` }]);
    });

    it("without a reason the sentence works as before", async () => {
        const a = new ChatAgent({ brain: new RulesBrain(), runtime: new FakeRuntime(), limits: DEFAULT_LIMITS });
        await a.send("Voglio rendere lo zaino dell'ordine 1042");
        const calls = (a as unknown as { messages: { role: string; toolCalls?: { args: Record<string, unknown> }[] }[] }).messages.flatMap((m) => m.toolCalls ?? []);
        expect(calls[0].args.motivo).toBe("Richiesto da Marta in chat");
    });

    it("the label link is kept only on the shop's origin, under /resi/<token>", () => {
        const ok = `${SHOP}/resi/${"a".repeat(22)}`;
        expect(labelCard({ return_id: "RET-9", label: { url: ok } }, SHOP)).toEqual({ kind: "label", returnId: "RET-9", url: ok });
        for (const bad of [`http://aurora-outdoor.localhost/resi/${"a".repeat(22)}`, `https://evil.test/resi/${"a".repeat(22)}`, `${SHOP}/resi/123`, `${ok}?x=1`, "javascript:alert(1)", undefined])
            expect(labelCard({ return_id: "RET-9", label: { url: bad } }, SHOP)).toBeUndefined();
    });
});

describe("catalogue channel named in chat", () => {
    it("'cerca … via MCP' asks the same search through MCP; the text says so", async () => {
        const a = new ChatAgent({ brain: new RulesBrain(), runtime: new FakeRuntime(), limits: DEFAULT_LIMITS });
        const r = await a.send("Cerca una giacca via MCP");
        expect(r.reply).toBe("Ecco 2 prodotti (via MCP).");
        const calls = (a as unknown as { messages: { role: string; toolCalls?: { name: string; args: Record<string, unknown> }[] }[] }).messages.flatMap((m) => m.toolCalls ?? []);
        expect(calls[0]).toMatchObject({ name: "cerca_prodotti", args: { testo: "giacca", canale: "mcp" } });
    });
});
