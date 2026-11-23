// S7 Sito: the Personal Agent's own browser joins the Session (section 6), signed out and signed in.
import { SimBrowser, parseForm } from "../browser.ts";
import type { CompanySession } from "../poppy-client.ts";
import { challengeOf, connect, signIn } from "./common.ts";
import type { Scenario, ScenarioContext } from "./types.ts";

async function join(ctx: ScenarioContext, browser: SimBrowser, session: CompanySession, endpoint: string, signedIn: boolean) {
    const page = await browser.request("GET", endpoint); // step 1, in the agent's browser
    const form = parseForm(page.text, "/poppy/browser-session");
    const code = form?.fields.code;
    if (!code) throw new Error("no code on the browser-session page");
    // Step 2: the code is read from the agent's own browser and authorized by the agent itself.
    const auth = await session.send("POST", `${endpoint}/authorize`, { json: { code }, signedIn });
    if (auth.status !== 204) return { auth, joined: undefined };
    const joined = await browser.request("POST", endpoint, { code }); // step 3
    return { auth, joined };
}

export const s7: Scenario = {
    id: "S7",
    title: "Sito",
    priority: "SHOULD",
    summary: "Il browser del PA si unisce alla Session (codice monouso + cookie). Anonimo: \"i miei ordini\" va al login; con poppy:browser-sign-in: elenco.",
    async run(ctx) {
        const c = await connect(ctx, ctx.agent);
        const endpoint = c.company.document.web?.browser_session_endpoint as string;
        const ordersPage = `${c.company.origin}/ordini`;

        const anon = new SimBrowser(ctx.http(ctx.agent).withActor("Browser del Demo Agent"));
        const a = await join(ctx, anon, c.session, endpoint, false);
        const anonPage = await anon.request("GET", ordersPage);
        ctx.check(
            "Join anonimo: \"i miei ordini\" rimanda al login",
            a.auth.status === 204 && a.joined?.status === 303 && anonPage.status === 302 && /accedi/.test(anonPage.headers.location ?? ""),
            `authorize HTTP ${a.auth.status}, join HTTP ${a.joined?.status}, /ordini HTTP ${anonPage.status} → ${anonPage.headers.location}`,
        );

        // A token without poppy:browser-sign-in can't sign the browser in.
        await signIn(ctx, c, ctx.agent, ["orders:read"]);
        const noScope = await join(ctx, new SimBrowser(ctx.http(ctx.agent).withActor("Browser del Demo Agent")), c.session, endpoint, true);
        ctx.check(
            "Senza poppy:browser-sign-in il join con accesso è rifiutato",
            noScope.auth.status === 403 && /poppy:browser-sign-in/.test(challengeOf(noScope.auth.headers)),
            `HTTP ${noScope.auth.status} ${challengeOf(noScope.auth.headers)}`,
        );

        await signIn(ctx, c, ctx.agent, ["orders:read", "poppy:browser-sign-in"]);
        const signed = new SimBrowser(ctx.http(ctx.agent).withActor("Browser del Demo Agent"));
        const s = await join(ctx, signed, c.session, endpoint, true);
        const list = await signed.request("GET", ordersPage);
        ctx.check(
            "Join con poppy:browser-sign-in: \"i miei ordini\" mostra l'elenco",
            s.auth.status === 204 && list.status === 200 && /1042/.test(list.text),
            `authorize HTTP ${s.auth.status}, /ordini HTTP ${list.status}: ${[...list.text.matchAll(/Ordine #(\d+)/g)].map((m) => `#${m[1]}`).join(", ")}`,
        );
        const browserCalls = ctx.trace.calls.filter((x) => x.actor === "Browser del Demo Agent");
        ctx.check(
            "Il token non passa mai dal browser",
            browserCalls.length > 0 && browserCalls.every((x) => !x.credentials.accessToken && !x.credentials.sessionJwt),
            `${browserCalls.length} richieste del browser, solo con il cookie del negozio (${signed.cookies.names(c.company.domain).join(", ")})`,
        );
    },
};
