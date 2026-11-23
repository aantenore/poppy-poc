// S3 Rifiuto guidato: the Company says exactly what is missing, at the API (section 7) and in the
// conversation (8.11).
import { ConversationClient } from "../conversation-client.ts";
import { challengeOf, connect, signIn } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s3: Scenario = {
    id: "S3",
    title: "Rifiuto guidato",
    priority: "MUST",
    summary: "Ordini senza token: 401 con lo scope richiesto. In chat: evento authorization / insufficient_scope.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);
        const res = await c.session.send("GET", `${c.apiBase}/orders`);
        const www = challengeOf(res.headers);
        ctx.check(
            "API ordini senza token: 401 con lo scope necessario",
            res.status === 401 && /scope="orders:read"/.test(www) && !/error=/.test(www),
            `HTTP ${res.status}, WWW-Authenticate: ${www}`,
        );

        const endpoint = c.company.document.agent.protocols.find((p: { type: string }) => p.type === "poppy").endpoint;
        const chat = new ConversationClient(c.session, endpoint);
        await chat.start("Dov'è il mio ordine #1042?");
        await chat.readUntil();
        const auth = chat.seen.find((e) => e.type === "authorization");
        ctx.check(
            "In chat l'assistente chiede l'accesso con un evento authorization",
            auth?.error === "insufficient_scope" && auth.scope === "orders:read",
            auth ? `evento authorization: error=${auth.error}, scope=${auth.scope}` : "nessun evento authorization",
        );

        await signIn(ctx, c, ctx.agent, ["orders:read"]);
        await chat.send("Dov'è il mio ordine #1042?");
        const fresh = await chat.readUntil();
        const answer = fresh.find((e) => e.type === "message" && e.message?.role === "company")?.message?.text ?? "";
        ctx.check("Dopo il login la stessa conversazione continua e risponde", /1042/.test(answer), answer || "nessuna risposta");
        await chat.action("close");
    },
};
