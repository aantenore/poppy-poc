// S5 Reso orchestrato su servizi distribuiti: one request from the Personal Agent, idempotency
// (Idempotency-Key on the API, request IDs in conversations 8.3), and a payments timeout that is
// retried without a second refund.
import { randomUUID } from "node:crypto";
import { ConversationClient } from "../conversation-client.ts";
import { randomId } from "../signer.ts";
import { connect, signIn } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s5: Scenario = {
    id: "S5",
    title: "Reso orchestrato su servizi distribuiti",
    priority: "MUST",
    summary: "\"Rendi la giacca dell'ordine #1042\": un'unica richiesta, sei servizi, timeout dei pagamenti senza doppio rimborso.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);
        await signIn(ctx, c, ctx.agent, ["orders:read", "returns:create"]);
        await ctx.admin.paymentsTimeoutNext(1); // the PSP's next answer arrives too late

        const key = randomUUID();
        const body = { item_id: "itm_1042_1", reason: "Non abbastanza calda" };
        const first = await c.session.send("POST", `${c.apiBase}/orders/1042/returns`, { json: body, headers: { "idempotency-key": key }, timeoutMs: 20000 });
        const r = first.json as { return_id?: string; status?: string; refund?: { refund_id: string; amount: number; attempts: number }; label?: { url: string } };
        ctx.check(
            "Un'unica richiesta del PA: reso completato",
            first.status === 201 && r.status === "completed",
            `HTTP ${first.status}: reso ${r.return_id}, rimborso ${r.refund?.refund_id} di ${r.refund?.amount} EUR, etichetta ${r.label?.url ?? "-"}`,
        );
        ctx.check("Timeout dei pagamenti: il gateway riprova con la stessa chiave", (r.refund?.attempts ?? 0) >= 2, `tentativi di rimborso: ${r.refund?.attempts}`);

        const again = await c.session.send("POST", `${c.apiBase}/orders/1042/returns`, { json: body, headers: { "idempotency-key": key } });
        const refunds = await ctx.admin.refunds();
        ctx.check(
            "Stessa chiave e stesso corpo: stessa risposta, nessun doppio rimborso",
            again.status === 201 && JSON.stringify(again.json) === JSON.stringify(first.json) && refunds.length === 1,
            `HTTP ${again.status} (${again.headers["idempotent-replayed"] ? "risposta riprodotta" : "nuova"}); rimborsi registrati dal PSP: ${refunds.length}`,
        );

        const conflict = await c.session.send("POST", `${c.apiBase}/orders/1042/returns`, { json: { ...body, item_id: "itm_1042_2" }, headers: { "idempotency-key": key } });
        ctx.check("Stessa chiave, corpo diverso: rifiutata", conflict.status === 422, `HTTP ${conflict.status} ${(conflict.json as { error?: string })?.error ?? ""}`);

        // Conversations use the protocol's request IDs (8.3).
        const endpoint = c.company.document.agent.protocols.find((p: { type: string }) => p.type === "poppy").endpoint;
        const chat = new ConversationClient(c.session, endpoint);
        await chat.start("Il reso della giacca risulta aperto?");
        await chat.readUntil();
        const id = `msg_${randomId(12)}`;
        const a = await chat.send("Grazie, attendo l'etichetta.", { requestId: id });
        const b = await chat.send("Grazie, attendo l'etichetta.", { requestId: id });
        const d = await chat.send("Messaggio diverso con lo stesso id", { requestId: id });
        ctx.check(
            "Conversazione: stesso id e corpo → stessa risposta; corpo diverso → request_id_conflict",
            a.status === 202 && b.status === 202 && d.status === 409 && (d.json as { error?: string }).error === "request_id_conflict",
            `HTTP ${a.status}, ${b.status}, ${d.status} ${(d.json as { error?: string })?.error ?? ""}`,
        );
        await chat.action("close");

        // The same sid reaches every service behind the gateway.
        const events = await ctx.admin.auditEvents({ sid: c.session.sid });
        const services = [...new Set(events.filter((e) => !e.component.startsWith("gateway")).map((e) => e.component))].sort();
        const expected = ["inventory", "loyalty", "orders", "payments", "returns", "shipping"];
        ctx.check("Traccia completa con lo stesso sid in tutti i servizi", expected.every((s) => services.includes(s)), `servizi con sid ${c.session.sid.slice(0, 8)}…: ${services.join(", ")}`);
    },
};
