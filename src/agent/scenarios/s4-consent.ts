// S4 Consenso minimo e incrementale (spec 4.5, 4.7, section 7).
import { randomUUID } from "node:crypto";
import { McpClient } from "../poppy-client.ts";
import { challengeOf, connect, signIn } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s4: Scenario = {
    id: "S4",
    title: "Consenso minimo e incrementale",
    priority: "MUST",
    summary: "Login con solo orders:read: lettura ok, reso 403. Nuovo login con tutti gli scope necessari: ok.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);

        const first = await signIn(ctx, c, ctx.agent, ["orders:read"]);
        ctx.check("Marta approva solo la lettura degli ordini", first.scopes.join(" ") === "orders:read", `scope concessi: ${first.scopes.join(" ")}`);

        const orders = await c.session.send("GET", `${c.apiBase}/orders`);
        const list = (orders.json as { orders?: { orderId: string }[] })?.orders ?? [];
        ctx.check("Lettura ordini consentita", orders.status === 200 && list.length > 0, `ordini: ${list.map((o) => `#${o.orderId}`).join(", ")}`);

        const key = randomUUID();
        const denied = await c.session.send("POST", `${c.apiBase}/orders/1038/returns`, {
            json: { item_id: "itm_1038_1", reason: "Taglia sbagliata" },
            headers: { "idempotency-key": key },
        });
        const www = challengeOf(denied.headers);
        ctx.check(
            "Creazione reso rifiutata: manca returns:create",
            denied.status === 403 && /insufficient_scope/.test(www) && /returns:create/.test(www),
            `HTTP ${denied.status}, WWW-Authenticate: ${www}`,
        );

        // 4.7: the new sign-in asks again for every scope still needed, not only the missing one.
        const second = await signIn(ctx, c, ctx.agent, ["orders:read", "returns:create", "loyalty:read"]);
        const revoked = await c.oauth.revoke(first.refreshToken);
        ctx.check(
            "Nuovo login con tutti gli scope necessari; il vecchio refresh token è revocato",
            ["orders:read", "returns:create", "loyalty:read"].every((s) => second.scopes.includes(s)) && revoked === 200,
            `scope concessi: ${second.scopes.join(" ")}; revoca HTTP ${revoked}`,
        );

        const created = await c.session.send("POST", `${c.apiBase}/orders/1038/returns`, {
            json: { item_id: "itm_1038_1", reason: "Taglia sbagliata" },
            headers: { "idempotency-key": key },
        });
        const ret = created.json as { return_id?: string; status?: string };
        ctx.check("Reso creato con il nuovo consenso", created.status === 201 && ret.status === "completed", `HTTP ${created.status}, reso ${ret.return_id ?? "-"}`);

        // 4.5: a token for the MCP server is requested with resource = its url and works only there.
        const mcpUrl = (c.company.document.apis as { type: string; url: string }[]).find((a) => a.type === "mcp")!.url;
        const defaultToken = c.session.accessToken;
        const mcp = new McpClient(c.session, mcpUrl);
        const wrong = await mcp.initialize();
        const mcpTokens = await c.oauth.refresh(second.refreshToken, { resource: mcpUrl });
        c.session.accessToken = mcpTokens.accessToken;
        const mcp2 = new McpClient(c.session, mcpUrl);
        await mcp2.initialize();
        const { res, result } = await mcp2.callTool("get_loyalty_points", {});
        c.session.accessToken = defaultToken;
        ctx.check(
            "Token dedicato al server MCP (resource), il token generico lì non vale",
            wrong.status === 401 && /invalid_token/.test(challengeOf(wrong.headers)) && res.status === 200,
            `token generico su MCP: HTTP ${wrong.status}; token MCP: punti ${(result as { balance?: number })?.balance ?? "?"}`,
        );
    },
};
