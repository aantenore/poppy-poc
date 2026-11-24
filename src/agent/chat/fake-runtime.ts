// In-memory runtime with the seed data, for tests and offline evaluation: same contract as the
// Poppy runtime, no network. It records every action so a grader can check the tool trace.
import { readFileSync } from "node:fs";
import type { BrandProfile } from "./brain.ts";
import type { ToolOutcome, ToolRuntime } from "./agent.ts";
import { toolByName } from "./tools.ts";

const seed = (f: string) => JSON.parse(readFileSync(new URL(`../../../data/seed/${f}`, import.meta.url), "utf8"));

export class FakeRuntime implements ToolRuntime {
    readonly executed: string[] = [];
    readonly returns: { ordine: string; articolo: string }[] = [];
    readonly signIns: string[][] = [];
    private granted = new Set<string>();
    // What Marta approves on the Company's page; by default everything asked.
    approve: (scopes: string[]) => string[] = (s) => s;
    // Extra fields mixed into every result (tests use it to plant credentials).
    extra: Record<string, unknown> = {};
    private products = (seed("catalog.json") as any[]).filter((p) => p.brand === "aurora-outdoor");
    private orders = ((seed("orders.json") as { orders: any[] }).orders ?? []).filter((o) => o.brand === "aurora-outdoor");

    profile(): BrandProfile {
        return { name: "Aurora Outdoor", domain: "aurora-outdoor.localhost", excludedTasks: [{ task: "Pagare con una gift card", alternative: "Le gift card si usano solo alla cassa del sito o in negozio." }] };
    }

    grantedScopes(): string[] {
        return [...this.granted];
    }

    async signIn(scopes: string[]): Promise<{ granted: string[] }> {
        this.signIns.push(scopes);
        for (const s of this.approve(scopes)) this.granted.add(s);
        return { granted: this.grantedScopes() };
    }

    private order(n: string) {
        return this.orders.find((o) => o.orderId === n);
    }

    private item(n: string, article: string) {
        const words = article.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        return this.order(n)?.items.find((i: any) => words.some((w) => i.name.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 1)))));
    }

    async describeIrreversible(_name: string, args: Record<string, unknown>): Promise<{ summary: string } | { error: string }> {
        const item = this.item(String(args.ordine), String(args.articolo));
        if (!item) return { error: `Nell'ordine #${String(args.ordine)} non trovo «${String(args.articolo)}».` };
        return { summary: `Rendere «${item.name} (${item.size})» dell'ordine #${String(args.ordine)}. Motivo: «${String(args.motivo)}». Rimborso di ${item.price.amount} EUR.` };
    }

    async execute(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
        this.executed.push(name);
        const missing = (toolByName(name)?.scopes ?? []).filter((s) => !this.granted.has(s));
        if (missing.length) return { kind: "consent", scopes: missing, reason: "Il negozio chiede il permesso di Marta." };
        const ok = (data: Record<string, unknown>): ToolOutcome => ({ kind: "ok", data: { ...data, ...this.extra }, source: `Aurora Outdoor · ${name}` });
        const q = (s: unknown) => String(s ?? "").toLowerCase().slice(0, 5);
        switch (name) {
            case "cerca_prodotti":
                return ok({ products: this.products.filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(q(args.testo))) });
            case "disponibilita": {
                const p = this.products.find((x) => `${x.name} ${x.sku}`.toLowerCase().includes(q(args.prodotto)));
                if (!p) return { kind: "error", message: "Prodotto non trovato." };
                return ok({ name: p.name, sku: p.sku, size: args.taglia, locations: [{ name: "Magazzino centrale Verona", type: "warehouse", quantity: 12 }] });
            }
            case "elenca_ordini":
                return ok({ orders: this.orders.map((o) => ({ orderId: o.orderId, placedAt: o.placedAt, status: o.status })) });
            case "dettaglio_ordine": {
                const o = this.order(String(args.numero));
                return o ? ok(o) : { kind: "error", message: "Il negozio non l'ha trovato." };
            }
            case "punti_fedelta":
                return ok({ balance: 1085, currency: "punti" });
            case "avvia_reso": {
                if (!this.item(String(args.ordine), String(args.articolo))) return { kind: "error", message: "Articolo non trovato." };
                this.returns.push({ ordine: String(args.ordine), articolo: String(args.articolo) });
                return ok({ return_id: `RET-${this.returns.length}`, status: "completed", refund: { amount: 189 } });
            }
            case "chiedi_al_negozio":
                return ok({ messaggi: [{ autore: "Assistente Aurora (AI)", testo: "Spediamo in 2-3 giorni lavorativi." }] });
            case "parla_con_persona":
                return ok({ messaggi: [{ autore: "Giulia (persona)", testo: "Ciao, sono Giulia del servizio clienti." }] });
            default:
                return { kind: "error", message: "Strumento non previsto." };
        }
    }
}
