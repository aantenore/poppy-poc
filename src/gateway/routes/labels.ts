// Return labels: the page the link in the chat opens (the carrier's label, demo data only). The
// link carries a random token, so labels can't be listed by trying numbers; no account data is shown.
import type { FastifyInstance } from "fastify";
import { HttpError } from "../app.ts";
import { contextFrom } from "../services.ts";

type Label = { labelId: string; carrier: string; trackingCode: string; returnId: string; orderId: string; item: string; createdAt: string };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function labelRoutes(app: FastifyInstance): void {
    const { brand, services } = app.gatewayDeps;

    app.get("/resi/:token", async (req, reply) => {
        const { token } = req.params as { token: string };
        if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw new HttpError(404, { error: "not_found" });
        const l = await services.call<Label>("shipping", "GET", `/labels/${token}`, contextFrom(brand.id, undefined));
        const row = (k: string, v: string) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
        return reply
            .header("cache-control", "no-store")
            .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'")
            .type("text/html; charset=utf-8")
            .send(`<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Etichetta di reso ${esc(l.labelId)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:30rem;margin:2rem auto;padding:0 1rem;color:#1c1917}.label{border:2px dashed #57534e;padding:1rem 1.25rem}h1{font-size:1.2rem;margin:0 0 .75rem}th{text-align:left;padding:.25rem 1rem .25rem 0;color:#57534e;font-weight:500}td{font-weight:600}.code{font:600 1.4rem ui-monospace,monospace;letter-spacing:.08em;margin:.75rem 0}.note{color:#57534e;font-size:.85rem}</style>
<div class="label"><h1>${esc(brand.name)} · Etichetta di reso</h1>
<div class="code">${esc(l.trackingCode)}</div>
<table>${row("Corriere", l.carrier)}${row("Reso", l.returnId)}${row("Ordine", `#${l.orderId}`)}${row("Articolo", l.item)}${row("Ritiro", "A domicilio, all'indirizzo di consegna dell'ordine")}${row("Destinazione", `Magazzino resi ${brand.name}`)}</table></div>
<p class="note">Etichetta di prova: nessun dato reale. Stampala e attaccala al pacco.</p></html>`);
    });
}
