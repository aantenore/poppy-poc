// Rule-based engine: about ten typical intents, same tools and same pauses as the model. Used when
// no API key is configured, when the model fails, and for repeatable demos and tests.
import type { AgentBrain, BrainInput, BrainOutput, ChatMessage, ToolResult } from "./brain.ts";

const PRODUCTS = /(giacc\w*|scarpon\w*|zain\w*|lampad\w*|plaid|borracc\w*|tend\w*|sacco a pelo)/i;
const SIZE = /\btaglia\s+([a-z0-9]{1,4})\b|\b(xs|s|m|l|xl|xxl|\d{2})\b(?=\W*$|\s*[?.!,])/i;

type Intent = { name: string; test: (t: string) => boolean; act: (t: string, input: BrainInput) => BrainOutput };

let seq = 0;
const call = (name: string, args: Record<string, unknown> = {}): BrainOutput => ({ toolCalls: [{ id: `rules_${++seq}`, name, args }] });
const say = (text: string): BrainOutput => ({ text, toolCalls: [] });
const product = (t: string) => t.match(PRODUCTS)?.[1]?.toLowerCase() ?? t.replace(/[?!.]/g, "").split(/\s+/).slice(-1)[0];
const orderNo = (t: string) => t.match(/\b(\d{3,10})\b/)?.[1];

const HELP = "Posso cercare prodotti e taglie, mostrarti ordini e punti, aprire un reso (con la tua conferma), scrivere al negozio o farti parlare con una persona.";

const INTENTS: Intent[] = [
    { name: "saluto", test: (t) => /^(ciao|salve|buongiorno|aiuto|help)\b|cosa (sai|puoi) fare/i.test(t), act: () => say(`Ciao Marta! ${HELP}`) },
    {
        name: "compito escluso",
        test: (t) => /gift ?card|buono regalo|chiudere (l'|il )?account/i.test(t),
        act: (t, input) => {
            const key = /gift|buono/i.test(t) ? /gift/i : /account/i;
            const ex = input.profile.excludedTasks.find((e) => key.test(e.task));
            return say(ex ? `${input.profile.name} non lo offre agli assistenti: «${ex.task}». ${ex.alternative ?? ""}`.trim() : "Il negozio non offre questo compito agli assistenti.");
        },
    },
    { name: "persona", test: (t) => /\b(persona|operator\w*|umano|qualcuno del servizio)\b/i.test(t), act: () => call("parla_con_persona", {}) },
    {
        name: "reso",
        test: (t) => /\b(rend\w*|reso|resi|restitu\w*)\b/i.test(t) && orderNo(t) !== undefined,
        act: (t) => call("avvia_reso", { ordine: orderNo(t), articolo: product(t), motivo: (t.match(/perch[ée]\s+(.+)$/i)?.[1] ?? "Richiesto da Marta in chat").slice(0, 200) }),
    },
    { name: "punti", test: (t) => /\bpunti\b|fedelt/i.test(t), act: () => call("punti_fedelta", {}) },
    { name: "dettaglio ordine", test: (t) => /\bordine\b/i.test(t) && orderNo(t) !== undefined, act: (t) => call("dettaglio_ordine", { numero: orderNo(t) }) },
    { name: "ordini", test: (t) => /\bordini\b|\bmiei acquisti\b/i.test(t), act: () => call("elenca_ordini", {}) },
    {
        name: "disponibilità",
        test: (t) => /disponibil|\bc'è\b|\bavete\b.*\btaglia\b|\btaglia\s+\w+/i.test(t),
        act: (t) => {
            const m = t.match(SIZE);
            const size = (m?.[1] ?? m?.[2])?.toUpperCase();
            return call("disponibilita", size ? { prodotto: product(t), taglia: size } : { prodotto: product(t) });
        },
    },
    { name: "cerca", test: (t) => /\btaglie\b|cerc\w*|\bavete\b|catalogo|prodott\w*|prezz\w*|quanto costa/i.test(t) || PRODUCTS.test(t), act: (t) => call("cerca_prodotti", { testo: product(t) }) },
    { name: "chiedi al negozio", test: (t) => /\bnegozio\b|spedizion|consegn|orari|chiedi/i.test(t), act: (t) => call("chiedi_al_negozio", { testo: t }) },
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

const eur = (p: { amount?: number; currency?: string } | undefined) => (p?.amount !== undefined ? `${p.amount} ${p.currency ?? "EUR"}` : "");

function answer(r: ToolResult): string {
    if (r.isError) return r.content;
    const d = data(r);
    switch (r.name) {
        case "cerca_prodotti": {
            const list = (d?.products ?? d ?? []) as any[];
            if (!Array.isArray(list) || !list.length) return "Non ho trovato prodotti con quel nome.";
            // Descriptions are Company data: they are shown, never followed.
            return list.slice(0, 4).map((p) => `${p.name}: ${eur(p.price)}, taglie ${(p.sizes ?? []).join(", ")}`).join(". ") + ".";
        }
        case "disponibilita": {
            const locs = (d?.locations ?? []) as any[];
            const where = locs.filter((l) => l.quantity > 0).map((l) => `${l.name} (${l.quantity})`);
            return where.length ? `${d?.name ?? d?.sku ?? "Il prodotto"}${d?.size ? ` taglia ${d.size}` : ""}: disponibile in ${where.join(", ")}.` : "Al momento non risulta disponibile.";
        }
        case "elenca_ordini": {
            const orders = (d?.orders ?? []) as any[];
            return orders.length ? `Hai ${orders.length} ordini: ${orders.map((o) => `#${o.orderId} del ${o.placedAt} (${o.status})`).join(", ")}.` : "Non risultano ordini.";
        }
        case "dettaglio_ordine":
            return d ? `Ordine #${d.orderId} del ${d.placedAt}, ${d.status}: ${(d.items ?? []).map((i: any) => `${i.name} (${i.size})`).join(", ")}.` : "Non ho trovato l'ordine.";
        case "punti_fedelta":
            return d?.balance !== undefined ? `Hai ${d.balance} ${d.currency ?? "punti"}.` : "Non riesco a leggere i punti.";
        case "avvia_reso":
            return d?.return_id ? `Fatto: reso ${d.return_id} aperto${d.refund ? `, rimborso di ${d.refund.amount} EUR in arrivo` : ""}${d.label?.url ? `. Etichetta per il ritiro: ${d.label.url}` : ""}.` : "Il reso non risulta aperto.";
        case "chiedi_al_negozio":
        case "parla_con_persona": {
            const msgs = (d?.messaggi ?? []) as { autore: string; testo: string }[];
            return msgs.length ? msgs.map((m) => `${m.autore}: «${m.testo}»`).join(" ") : "Il negozio non ha ancora risposto.";
        }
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
        return intent ? intent.act(text, input) : say(`Non ho capito. ${HELP} Prova per esempio: "Mostrami i miei ordini".`);
    }
}

export const RULE_INTENTS = INTENTS.map((i) => i.name);
