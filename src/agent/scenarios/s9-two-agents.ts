// S9 Due PA, stesso utente: different consents and different User IDs (5.1); one issuer for two
// brands means the same User ID on both domains (3.2).
import { connect, signIn } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s9: Scenario = {
    id: "S9",
    title: "Due PA, stesso utente",
    priority: "COULD",
    summary: "Demo Agent e Agente B per Marta su Aurora Home: consensi diversi, User ID diversi, vista amministrativa.",
    async run(ctx) {
        const a = await connect(ctx, ctx.agent, "aurora-home");
        const b = await connect(ctx, ctx.agentB, "aurora-home");
        await signIn(ctx, a, ctx.agent, ["orders:read", "returns:create"]);
        await signIn(ctx, b, ctx.agentB, ["orders:read"]);

        const ordersA = await a.session.send("GET", `${a.apiBase}/orders`);
        const ordersB = await b.session.send("GET", `${b.apiBase}/orders`);
        const idsA = ((ordersA.json as { orders?: { orderId: string }[] }).orders ?? []).map((o) => o.orderId).join(",");
        const idsB = ((ordersB.json as { orders?: { orderId: string }[] }).orders ?? []).map((o) => o.orderId).join(",");
        ctx.check("Stesso account, stessi ordini per entrambi i PA", ordersA.status === 200 && ordersB.status === 200 && idsA === idsB, `ordini: ${idsA}`);

        const retB = await b.session.send("POST", `${b.apiBase}/orders/1043/returns`, { json: { item_id: "itm_1043_1" }, headers: { "idempotency-key": "s9-b" } });
        ctx.check("Agente B ha un consenso più ristretto: niente resi", retB.status === 403, `Agente B, reso: HTTP ${retB.status}`);

        ctx.check(
            "User ID diversi: ogni PA assegna il proprio (5.1)",
            a.session.userId !== b.session.userId,
            `Demo Agent ${a.session.userId.slice(0, 10)}…, Agente B ${b.session.userId.slice(0, 10)}…`,
        );
        const outdoor = await connect(ctx, ctx.agent, "aurora-outdoor");
        ctx.check(
            "Stesso issuer per i due brand: stesso User ID del Demo Agent su entrambi (3.2)",
            outdoor.session.userId === a.session.userId,
            `issuer ${a.company.identifier}`,
        );

        const grants = (await ctx.admin.grants()).filter((g) => !g.revokedAt);
        const sessions = (await ctx.admin.sessions("aurora-home")) as { clientId: string; userId: string; accountId?: string }[];
        const view = grants.map((g) => `${g.clientId.replace(/^https:\/\//, "").replace(/\/agent\.json$/, "")}: ${g.scopes.join(" ")}`);
        ctx.check(
            "Vista amministrativa: consensi e Session distinti per PA",
            grants.length === 2 && new Set(sessions.map((s) => s.clientId)).size === 2,
            `${view.join("; ")}; Session su Aurora Home: ${sessions.length}`,
        );
    },
};
