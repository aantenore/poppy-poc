// Rule-based engine: the demo's four paths (catalogue, cart and checkout, orders, returns), same
// tools and same pauses as the model. Used when no API key is configured, when the model fails,
// and for repeatable demos and tests. Anything else gets the fixed out-of-scope answer.
import type { AgentBrain, BrainInput, BrainOutput, ChatMessage, ToolResult } from "./brain.ts";
import { ONE_SIZE, sizeText } from "../../shared/sizes.ts";
import { LABEL_IN_CARD, OUT_OF_SCOPE } from "./tools.ts";

const ONE_SIZE_TEXT = sizeText(ONE_SIZE);

const PRODUCTS = /\b(jacket|boot|backpack|lamp|blanket|water bottle|bottle|tent|sleeping bag)s?\b/i;
const SIZE = /\bsize\s+([a-z0-9]{1,4})\b|\b(xs|s|m|l|xl|xxl|\d{2})\b(?=\W*$|\s*[?.!,])/i;

type Intent = { name: string; test: (t: string) => boolean; act: (t: string, input: BrainInput) => BrainOutput };

let seq = 0;
const call = (name: string, args: Record<string, unknown> = {}): BrainOutput => ({ toolCalls: [{ id: `rules_${++seq}`, name, args }] });
const say = (text: string): BrainOutput => ({ text, toolCalls: [] });
const product = (t: string) => t.match(PRODUCTS)?.[1]?.toLowerCase() ?? t.replace(/[?!.]/g, "").split(/\s+/).slice(-1)[0];
const orderNo = (t: string) => t.match(/\b(\d{3,10})\b/)?.[1];
const ARTICLE = /^(?:the|a|an|my|this|that)\s+/i;
// The product as Marta (or a card button) names it, e.g. "Stormline Insulated Jacket"; else the known word.
const named = (t: string, re: RegExp) => {
    const m = t.match(re)?.[1]?.trim().replace(ARTICLE, "").toLowerCase();
    return m && m.length > 1 ? m : product(t);
};
const ADD = /\b(?:add|put)\s+(.+?)(?:\s+(?:in\s+)?size\s+\S+)?(?:\s+(?:to|in|into)\s+(?:the\s+|my\s+)?cart)?\s*[.!?]*$/i;
const CHANNEL = /\s*\b(?:via|with|through|using)\s+(mcp|openapi)\b/i;
const RETURN = /\b(?:return|send\s+back)\s+(.+?)\s+(?:from|of|in)\s+(?:the\s+|my\s+)?order\b/i;
// The reason in Marta's words: "… because …", or after the order number ("… from order 1042, wrong size").
const reason = (t: string) => (t.match(/\bbecause\s+(.+)$/i)?.[1] ?? t.match(/\border\s+#?\d{3,10}\s*[,:;–-]\s*(.+?)\s*[.!]*$/i)?.[1] ?? "Requested by Marta in chat").slice(0, 200);

const size = (t: string) => {
    const m = t.match(SIZE);
    return (m?.[1] ?? m?.[2])?.toUpperCase();
};
const withSize = (t: string, key: string, args: Record<string, unknown>) => {
    const s = size(t);
    return s ? { ...args, [key]: s } : args;
};

// Order matters: the first match wins. Out-of-scope topics come first, so "pay with a gift
// card" never reaches the checkout.
const INTENTS: Intent[] = [
    { name: "out of scope", test: (t) => /gift ?card|voucher|\bpoints\b|loyalty|\b(person|operator\w*|human)\b|shipping|deliver\w*|account|address/i.test(t), act: () => say(OUT_OF_SCOPE) },
    { name: "greeting", test: (t) => /^(hi|hello|hey|good (?:morning|afternoon|evening)|help)\b|what can you do/i.test(t), act: () => say(`Hi Marta! ${OUT_OF_SCOPE}`) },
    {
        name: "return",
        test: (t) => /\b(return\w*|send back|refund)\b/i.test(t) && orderNo(t) !== undefined,
        act: (t) => call("start_return", { order: orderNo(t), item: named(t, RETURN), reason: reason(t) }),
    },
    { name: "checkout", test: (t) => /check ?out|proceed|\bbuy\b|\bpurchase\b|complete the order|confirm the order/i.test(t), act: () => call("checkout", {}) },
    { name: "add to cart", test: (t) => /\b(add|put)\b/i.test(t), act: (t) => call("add_to_cart", withSize(t, "size", { product: named(t, ADD) })) },
    { name: "cart", test: (t) => /\bcart\b|\bbasket\b/i.test(t), act: () => call("view_cart", {}) },
    { name: "order details", test: (t) => /\border\b/i.test(t) && orderNo(t) !== undefined, act: (t) => call("order_details", { number: orderNo(t) }) },
    { name: "orders", test: (t) => /\borders\b|\bmy purchases\b|\bhistory\b/i.test(t), act: () => call("list_orders", {}) },
    {
        name: "catalogue",
        test: (t) => /\bsizes?\b|\bsearch\w*|\bfind\b|\blook(?:ing)? for\b|do you have|catalog\w*|\bproducts?\b|\bprices?\b|how much|availab\w*|in stock|is there/i.test(t) || PRODUCTS.test(t),
        act: (t) => {
            // "… via MCP" / "… via OpenAPI": the channel Marta names, out of the search text.
            const ch = t.match(CHANNEL)?.[1]?.toLowerCase();
            const q = t.replace(CHANNEL, "").trim();
            return call("search_products", withSize(q, "size", { text: product(q), ...(ch ? { channel: ch } : {}) }));
        },
    },
];

// ---- answers from tool results -----------------------------------------------------------

function data(r: ToolResult): any {
    const m = r.content.match(/^<store_data[^>]*>([\s\S]*)<\/store_data>$/);
    try {
        return m ? JSON.parse(m[1]) : undefined;
    } catch {
        return undefined;
    }
}

// Set by the chat loop when the panel already draws these data as cards: the answer stays short.
const shown = (r: ToolResult) => /^<store_data[^>]* cards="shown"/.test(r.content);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pieces = (items: any[]) => count(items.reduce((n, i) => n + Number(i.quantity ?? 1), 0), "item", "items");

const eur = (p: { amount?: number; currency?: string } | undefined) => (p?.amount !== undefined ? `${p.amount} ${p.currency ?? "EUR"}` : "");

// A notice the code added to the result (a new Session with the shop) comes first, in its words;
// the code's note on text written for assistants (the highlighter matched) comes last.
function answer(r: ToolResult): string {
    if (r.isError) return r.content;
    const d = data(r);
    const body = (shown(r) && briefFor(r, d)) || answerFor(r, d);
    const text = typeof d?.notice === "string" ? `${d.notice} ${body}` : body;
    return r.notice ? `${text} ${r.notice}` : text;
}

// One or two sentences when the cards show the list; undefined: the full answer.
function briefFor(r: ToolResult, d: any): string | undefined {
    switch (r.name) {
        case "search_products": {
            const list = (d?.products ?? []) as any[];
            const a = d?.availability;
            const where = ((a?.locations ?? []) as any[]).filter((l) => l.quantity > 0).map((l) => l.name);
            const stock = a?.size ? ` ${a.name}${a.size === ONE_SIZE_TEXT ? "" : ` in size ${a.size}`}: ${where.length ? `available at ${where.join(", ")}` : "not available right now"}.` : "";
            const via = d?.channel ? ` (via ${d.channel})` : "";
            return `${list.length === 1 ? `Here is ${list[0].name}${via}.` : `Here are ${list.length} products${via}.`}${stock}`;
        }
        case "add_to_cart":
            return `Added. ${pieces(d?.items ?? [])} in the cart, total ${eur(d?.total)}.`;
        case "view_cart":
            return d?.items?.length ? `${pieces(d.items)} in the cart, total ${eur(d.total)}.` : undefined;
        case "list_orders":
            return `${(d?.orders ?? []).length === 1 ? "Here is your order" : `Here are your ${(d?.orders ?? []).length} orders`}${d?.channel ? ` (via ${d.channel})` : ""}.`;
        case "order_details":
            return d ? `Here is order #${d.orderId}, ${d.status}.` : undefined;
        case "start_return":
            return d?.return_id ? `Done: return ${d.return_id} ${d.status || "open"}${d.refund ? `; refund of ${d.refund.amount} EUR on its way` : ""}. The pickup label is ${LABEL_IN_CARD}.` : undefined;
        default:
            return undefined;
    }
}

function answerFor(r: ToolResult, d: any): string {
    switch (r.name) {
        case "search_products": {
            const list = (d?.products ?? []) as any[];
            if (!Array.isArray(list) || !list.length) return "I found no products with that name.";
            // Descriptions are Company data: they are shown, never followed.
            const sizes = (l: string[]) => (l.length === 1 && l[0] === ONE_SIZE_TEXT ? ONE_SIZE_TEXT : `sizes ${l.join(", ")}`);
            const found = list.slice(0, 4).map((p) => `${p.name}: ${eur(p.price)}, ${sizes(p.sizes ?? [])}`).join(". ") + ".";
            const a = d?.availability;
            if (!a) return found;
            const where = ((a.locations ?? []) as any[]).filter((l) => l.quantity > 0).map((l) => `${l.name} (${l.quantity})`);
            return `${found} ${a.name}${a.size ? (a.size === ONE_SIZE_TEXT ? `, ${ONE_SIZE_TEXT}` : ` size ${a.size}`) : ""}: ${where.length ? `available at ${where.join(", ")}` : "not available right now"}.`;
        }
        case "add_to_cart":
        case "view_cart": {
            const items = (d?.items ?? []) as any[];
            if (!items.length) return "The cart is empty.";
            const list = items.map((i) => `${i.name} (${i.size}) × ${i.quantity}`).join(", ");
            return `${r.name === "add_to_cart" ? "Added. " : ""}In the cart: ${list}. Total ${eur(d.total)}.`;
        }
        case "checkout":
            return d?.order_id ? `Done: order #${d.order_id} created, total ${eur(d.total)}. Simulated payment; you will find it among your orders.` : "The purchase does not appear to be completed.";
        case "list_orders": {
            const orders = (d?.orders ?? []) as any[];
            return orders.length ? `You have ${orders.length} orders: ${orders.map((o) => `#${o.orderId} of ${o.placedAt} (${o.status})`).join(", ")}.` : "No orders found.";
        }
        case "order_details":
            return d ? `Order #${d.orderId} of ${d.placedAt}, ${d.status}: ${(d.items ?? []).map((i: any) => `${i.name} (${i.size})`).join(", ")}.` : "I could not find the order.";
        case "start_return":
            return d?.return_id ? `Done: return ${d.return_id} ${d.status || "open"}${d.refund ? `; refund of ${d.refund.amount} EUR on its way` : ""}.` : "The return does not appear to be open.";
        default:
            return "Done.";
    }
}

export class RulesBrain implements AgentBrain {
    readonly id = "rules" as const;

    async next(input: BrainInput): Promise<BrainOutput> {
        const last = input.messages[input.messages.length - 1] as ChatMessage | undefined;
        if (last?.role === "tool") return say(last.results.map(answer).join(" "));
        const text = last?.role === "user" ? last.text.trim() : "";
        const intent = INTENTS.find((i) => i.test(text));
        return intent ? intent.act(text, input) : say(OUT_OF_SCOPE);
    }
}

