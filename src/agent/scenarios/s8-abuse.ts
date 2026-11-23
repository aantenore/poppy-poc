// S8 Abuso e controllo: revocation by the User (5.5), replayed JWT (5.3), wrong htm/htu/aud/iat
// (5.3), a scope that wasn't granted (4.7, section 7), and blocking one Personal Agent (4.1).
import { signSessionJwt } from "../signer.ts";
import { OAuthClient, SignInError } from "../oauth.ts";
import { CompanySession } from "../poppy-client.ts";
import { challengeOf, connect, signIn } from "./common.ts";
import type { Scenario } from "./types.ts";

export const s8: Scenario = {
    id: "S8",
    title: "Abuso e controllo",
    priority: "MUST",
    summary: "Revoca, riuso del JWT, htm/htu/aud/iat sbagliati, scope non concesso, blocco di un solo PA.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);
        const url = `${c.apiBase}/orders`;

        // (a) Marta disconnects the agent in her account settings; the next call is refused.
        await signIn(ctx, c, ctx.agent, ["orders:read"]);
        const before = await c.session.send("GET", url);
        const settings = `${ctx.config.issuer}/account/apps`;
        const disconnected = await ctx.userBrowser().disconnect(settings, ctx.agent.clientId);
        const after = await c.session.send("GET", url);
        ctx.check(
            "(a) Revoca dall'utente: la chiamata successiva è rifiutata",
            before.status === 200 && disconnected && after.status === 401 && /invalid_token/.test(challengeOf(after.headers)),
            `prima HTTP ${before.status}; Marta scollega il Demo Agent da "App collegate"; dopo HTTP ${after.status} ${challengeOf(after.headers)}`,
        );
        c.session.accessToken = undefined;

        // (b) The same Session JWT sent twice.
        const hdr = await c.session.sessionHeader("GET", `${c.apiBase}/products?q=giacca`);
        const send = (h: string, u = `${c.apiBase}/products?q=giacca`, m = "GET") =>
            ctx.http(ctx.agent).send(m, u, { headers: { "poppy-session": h, "poppy-version": "1.0" } });
        const r1 = await send(hdr);
        const r2 = await send(hdr);
        ctx.check("(b) Riuso dello stesso JWT di Session (jti) rifiutato", r1.status === 200 && r2.status === 400 && (r2.json as { error?: string }).error === "invalid_session", `primo HTTP ${r1.status}, riuso HTTP ${r2.status} ${(r2.json as { error?: string })?.error ?? ""}`);

        // (c) Wrong htm, htu, aud, iat.
        const d = await ctx.agent.delegationFor(c.session.userId);
        const base = { clientId: ctx.agent.clientId, audience: c.company.identifier, sid: c.session.sid, userId: c.session.userId, method: "GET", url: `${c.apiBase}/products` };
        const variants: [string, string][] = [
            ["htm", await signSessionJwt({ ...base, method: "POST" }, d)],
            ["htu", await signSessionJwt({ ...base, url: `${c.apiBase}/session` }, d)],
            ["aud", await signSessionJwt({ ...base, audience: "https://login.altra-azienda.localhost" }, d)],
            ["iat", await signSessionJwt(base, d, { iat: Math.floor(Date.now() / 1000) - 3600 })],
        ];
        const results: string[] = [];
        let allRejected = true;
        for (const [name, jwt] of variants) {
            const r = await send(jwt, `${c.apiBase}/products`);
            const ok = r.status === 400 && (r.json as { error?: string }).error === "invalid_session";
            allRejected &&= ok;
            results.push(`${name}: HTTP ${r.status}`);
        }
        ctx.check("(c) htm, htu, aud e iat sbagliati rifiutati", allRejected, results.join("; "));

        // (d) A scope that wasn't granted: refused at the API and at the token endpoint.
        const t = await signIn(ctx, c, ctx.agent, ["orders:read"]);
        const loyalty = await c.session.send("GET", `${c.apiBase}/loyalty`);
        let refreshError = "";
        try {
            await c.oauth.refresh(t.refreshToken, { scopes: ["orders:read", "loyalty:read"] });
        } catch (e) {
            refreshError = e instanceof SignInError ? e.error : (e as Error).message;
        }
        ctx.check(
            "(d) Scope non concesso: 403 all'API, rifiutato anche al refresh",
            loyalty.status === 403 && /insufficient_scope/.test(challengeOf(loyalty.headers)) && refreshError === "invalid_scope",
            `API HTTP ${loyalty.status} ${challengeOf(loyalty.headers)}; refresh con loyalty:read → ${refreshError || "accettato"}`,
        );

        // (e) The administration blocks Agente B only.
        const httpB = ctx.http(ctx.agentB);
        const sessionB = new CompanySession(ctx.agentB, c.company, httpB);
        const bBefore = await sessionB.send("GET", `${c.apiBase}/products?q=giacca`);
        await ctx.admin.block(ctx.agentB.clientId, true);
        await new Promise((r) => setTimeout(r, 1200)); // gateways refresh the blocklist every second
        const bAfter = await new CompanySession(ctx.agentB, c.company, httpB).send("GET", `${c.apiBase}/products?q=giacca`);
        let bSignIn = "";
        try {
            await new OAuthClient(ctx.agentB, c.company, httpB).signIn(["orders:read"], ctx.userBrowser());
        } catch (e) {
            bSignIn = e instanceof SignInError ? e.error : (e as Error).message;
        }
        const demoStill = await c.session.send("GET", url);
        await ctx.admin.block(ctx.agentB.clientId, false);
        ctx.check(
            "(e) Agente B bloccato dall'amministrazione, il Demo Agent continua",
            bBefore.status === 200 && bAfter.status === 400 && bSignIn === "invalid_client" && demoStill.status === 200,
            `Agente B prima HTTP ${bBefore.status}, dopo HTTP ${bAfter.status} ${(bAfter.json as { error?: string })?.error ?? ""}, login ${bSignIn}; Demo Agent HTTP ${demoStill.status}`,
        );
    },
};
