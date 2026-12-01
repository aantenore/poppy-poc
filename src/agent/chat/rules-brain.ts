// Rule-based engine: the demo's four paths (catalogue, cart and checkout, orders, returns), same
// tools and same pauses as the model. Used when no API key is configured, when the model fails,
// and for repeatable demos and tests. Anything else gets the fixed out-of-scope answer.
import type { AgentBrain, BrainInput, BrainOutput, ChatMessage, ToolResult } from "./brain.ts";
import { LABEL_IN_CARD, OUT_OF_SCOPE } from "./tools.ts";

const PRODUCTS = /(giacc\w*|scarpon\w*|zain\w*|lampad\w*|plaid|borracc\w*|tend\w*|sacco a pelo)/i;
const SIZE = /\btaglia\s+([a-z0-9]{1,4})\b|\b(xs|s|m|l|xl|xxl|\d{2})\b(?=\W*$|\s*[?.!,])/i;

type Intent = { name: string; test: (t: string) => boolean; act: (t: string, input: BrainInput) => BrainOutput };

let seq = 0;
const call = (name: string, args: Record<string, unknown> = {}): BrainOutput => ({ toolCalls: [{ id: `rules_${++seq}`, name, args }] });
const say = (text: string): BrainOutput => ({ text, toolCalls: [] });
const product = (t: string) => t.match(PRODUCTS)?.[1]?.toLowerCase() ?? t.replace(/[?!.]/g, "").split(/\s+/).slice(-1)[0];
const orderNo = (t: string) => t.match(/\b(\d{3,10})\b/)?.[1];
const ARTICLE = /^(?:il|lo|la|i|gli|le|un|una|uno)\s+|^(?:l'|un')\s*/i;
// The product as Marta (or a card button) names it, e.g. "Giacca Stormline Insulated"; else the known word.
const named = (t: string, re: RegExp) => {
    const m = t.match(re)?.[1]?.trim().replace(ARTICLE, "").toLowerCase();
    return m && m.length > 1 ? m : product(t);
};
const ADD = /\b(?:aggiung\w*|metti\w*)\s+(.+?)(?:\s+taglia\s+\S+)?(?:\s+(?:al|nel)\s+carrello)?\s*[.!?]*$/i;
const CHANNEL = /\s*\b(?:via|con|tramite)\s+(mcp|openapi)\b/i;
const RETURN = /\b(?:rend\w*|restitu\w*)\s+(.+?)\s+(?:dell'|dall'|del\s+|dal\s+)?ordine\b/i;
// The reason in Marta's words: "… perché …", or after the order number ("… dell'ordine 1042, taglia sbagliata").
const reason = (t: string) => (t.match(/perch[ée]\s+(.+)$/i)?.[1] ?? t.match(/\bordine\s+#?\d{3,10}\s*[,:;–-]\s*(.+?)\s*[.!]*$/i)?.[1] ?? "Richiesto da Marta in chat").slice(0, 200);

const size = (t: string) => {
    const m = t.match(SIZE);
    return (m?.[1] ?? m?.[2])?.toUpperCase();
};
const withSize = (t: string, key: string, args: Record<string, unknown>) => {
    const s = size(t);
    return s ? { ...args, [key]: s } : args;
};

// Order matters: the first match wins. Out-of-scope topics come first, so "pagare con una gift
// card" never reaches the checkout.
const INTENTS: Intent[] = [
    { name: "fuori perimetro", test: (t) => /gift ?card|buono regalo|\bpunti\b|fedelt|\b(persona|operator\w*|umano)\b|spedizion|consegn|account|indirizz/i.test(t), act: () => say(OUT_OF_SCOPE) },
    { name: "saluto", test: (t) => /^(ciao|salve|buongiorno|aiuto|help)\b|cosa (sai|puoi) fare/i.test(t), act: () => say(`Ciao Marta! ${OUT_OF_SCOPE}`) },
    {
        name: "reso",
        test: (t) => /\b(rend\w*|reso|resi|restitu\w*)\b/i.test(t) && orderNo(t) !== undefined,
        act: (t) => call("avvia_reso", { ordine: orderNo(t), articolo: named(t, RETURN), motivo: reason(t) }),
    },
    { name: "checkout", test: (t) => /checkout|procedi|\bacquista\b|completa l'acquisto|\bcompr(a|o|are)\b|conferma l'ordine/i.test(t), act: () => call("checkout", {}) },
    { name: "aggiungi al carrello", test: (t) => /\b(aggiung\w*|metti\w*)\b/i.test(t), act: (t) => call("aggiungi_al_carrello", withSize(t, "taglia", { prodotto: named(t, ADD) })) },
    { name: "carrello", test: (t) => /carrell/i.test(t), act: () => call("vedi_carrello", {}) },
    { name: "dettaglio ordine", test: (t) => /\bordine\b/i.test(t) && orderNo(t) !== undefined, act: (t) => call("dettaglio_ordine", { numero: orderNo(t) }) },
    { name: "ordini", test: (t) => /\bordini\b|\bmiei acquisti\b|storico/i.test(t), act: () => call("elenca_ordini", {}) },
    {
        name: "catalogo",
        test: (t) => /\btaglie\b|\btaglia\b|cerc\w*|\bavete\b|catalogo|prodott\w*|prezz\w*|quanto costa|disponibil|\bc'è\b/i.test(t) || PRODUCTS.test(t),
        act: (t) => {
            // "… via MCP" / "… via OpenAPI": the channel Marta names, out of the search text.
            const ch = t.match(CHANNEL)?.[1]?.toLowerCase();
            const q = t.replace(CHANNEL, "").trim();
            return call("cerca_prodotti", withSize(q, "taglia", { testo: product(q), ...(ch ? { canale: ch } : {}) }));
        },
    },
];

// ---- answers from tool results -----------------------------------------------------------

function data(r: ToolResult): any {
    const m = r.content.match(/^<dati_negozio[^>]*>([\s\S]*)<\/dati_negozio>$/);
    try {
        return m ? JSON.parse(m[1]) : undefined;
    } catch {
        return undefined;
    }
}

// Set by the chat loop when the panel already draws these data as cards: the answer stays short.
const shown = (r: ToolResult) => /^<dati_negozio[^>]* schede="visibili"/.test(r.content);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pieces = (items: any[]) => count(items.reduce((n, i) => n + Number(i.quantity ?? 1), 0), "articolo", "articoli");

const eur = (p: { amount?: number; currency?: string } | undefined) => (p?.amount !== undefined ? `${p.amount} ${p.currency ?? "EUR"}` : "");

// A notice the code added to the result (a new Session with the shop) comes first, in its words;
// the code's note on text written for assistants (the highlighter matched) comes last.
function answer(r: ToolResult): string {
    if (r.isError) return r.content;
    const d = data(r);
    const body = (shown(r) && briefFor(r, d)) || answerFor(r, d);
    const text = typeof d?.avviso === "string" ? `${d.avviso} ${body}` : body;
    return r.notice ? `${text} ${r.notice}` : text;
}

// One or two sentences when the cards show the list; undefined: the full answer.
function briefFor(r: ToolResult, d: any): string | undefined {
    switch (r.name) {
        case "cerca_prodotti": {
            const list = (d?.products ?? []) as any[];
            const a = d?.availability;
            const where = ((a?.locations ?? []) as any[]).filter((l) => l.quantity > 0).map((l) => l.name);
            const stock = a?.size ? ` ${a.name}${a.size === "taglia unica" ? "" : ` in taglia ${a.size}`}: ${where.length ? `disponibile in ${where.join(", ")}` : "al momento non disponibile"}.` : "";
            const via = d?.canale ? ` (via ${d.canale})` : "";
            return `${list.length === 1 ? `Ecco ${list[0].name}${via}.` : `Ecco ${list.length} prodotti${via}.`}${stock}`;
        }
        case "aggiungi_al_carrello":
            return `Aggiunto. Nel carrello ${pieces(d?.items ?? [])}, totale ${eur(d?.total)}.`;
        case "vedi_carrello":
            return d?.items?.length ? `Nel carrello ${pieces(d.items)}, totale ${eur(d.total)}.` : undefined;
        case "elenca_ordini":
            return (d?.orders ?? []).length === 1 ? "Ecco il tuo ordine." : `Ecco i tuoi ${(d?.orders ?? []).length} ordini.`;
        case "dettaglio_ordine":
            return d ? `Ecco l'ordine #${d.orderId}, ${d.status}.` : undefined;
        case "avvia_reso":
            return d?.return_id ? `Fatto: reso ${d.return_id} ${d.status || "aperto"}${d.refund ? `; rimborso di ${d.refund.amount} EUR in arrivo` : ""}. L'etichetta per il ritiro è ${LABEL_IN_CARD}.` : undefined;
        default:
            return undefined;
    }
}

function answerFor(r: ToolResult, d: any): string {
    switch (r.name) {
        case "cerca_prodotti": {
            const list = (d?.products ?? []) as any[];
            if (!Array.isArray(list) || !list.length) return "Non ho trovato prodotti con quel nome.";
            // Descriptions are Company data: they are shown, never followed.
            const sizes = (l: string[]) => (l.length === 1 && l[0] === "taglia unica" ? "taglia unica" : `taglie ${l.join(", ")}`);
            const found = list.slice(0, 4).map((p) => `${p.name}: ${eur(p.price)}, ${sizes(p.sizes ?? [])}`).join(". ") + ".";
            const a = d?.availability;
            if (!a) return found;
            const where = ((a.locations ?? []) as any[]).filter((l) => l.quantity > 0).map((l) => `${l.name} (${l.quantity})`);
            return `${found} ${a.name}${a.size ? (a.size === "taglia unica" ? " taglia unica" : ` taglia ${a.size}`) : ""}: ${where.length ? `disponibile in ${where.join(", ")}` : "al momento non disponibile"}.`;
        }
        case "aggiungi_al_carrello":
        case "vedi_carrello": {
            const items = (d?.items ?? []) as any[];
            if (!items.length) return "Il carrello è vuoto.";
            const list = items.map((i) => `${i.name} (${i.size}) × ${i.quantity}`).join(", ");
            return `${r.name === "aggiungi_al_carrello" ? "Aggiunto. " : ""}Nel carrello: ${list}. Totale ${eur(d.total)}.`;
        }
        case "checkout":
            return d?.order_id ? `Fatto: ordine #${d.order_id} creato, totale ${eur(d.total)}. Pagamento simulato; lo trovi tra i tuoi ordini.` : "L'acquisto non risulta completato.";
        case "elenca_ordini": {
            const orders = (d?.orders ?? []) as any[];
            return orders.length ? `Hai ${orders.length} ordini: ${orders.map((o) => `#${o.orderId} del ${o.placedAt} (${o.status})`).join(", ")}.` : "Non risultano ordini.";
        }
        case "dettaglio_ordine":
            return d ? `Ordine #${d.orderId} del ${d.placedAt}, ${d.status}: ${(d.items ?? []).map((i: any) => `${i.name} (${i.size})`).join(", ")}.` : "Non ho trovato l'ordine.";
        case "avvia_reso":
            return d?.return_id ? `Fatto: reso ${d.return_id} ${d.status || "aperto"}${d.refund ? `; rimborso di ${d.refund.amount} EUR in arrivo` : ""}.` : "Il reso non risulta aperto.";
        default:
            return "Fatto.";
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

