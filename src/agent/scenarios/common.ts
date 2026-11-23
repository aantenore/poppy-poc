// Helpers shared by the scenarios.
import { discover, type Company } from "../discovery.ts";
import { OAuthClient, type Tokens } from "../oauth.ts";
import { CompanySession } from "../poppy-client.ts";
import type { AgentIdentity } from "../identity.ts";
import type { ScenarioContext } from "./types.ts";

export type Connected = { company: Company; session: CompanySession; oauth: OAuthClient; apiBase: string };

export async function connect(ctx: ScenarioContext, identity: AgentIdentity, brandId = "aurora-outdoor"): Promise<Connected> {
    const http = ctx.http(identity);
    const company = await discover(http, ctx.brand(brandId).domain);
    const session = new CompanySession(identity, company, http);
    const oauth = new OAuthClient(identity, company, http);
    const openapi = (company.document.apis ?? []).find((a: { type: string }) => a.type === "openapi");
    const desc = await http.send("GET", openapi.url);
    const apiBase = (desc.json as { servers: { url: string }[] }).servers[0].url;
    return { company, session, oauth, apiBase };
}

// Marta signs in on the Company's page in her own browser and approves the scopes (4.2).
export async function signIn(ctx: ScenarioContext, c: Connected, identity: AgentIdentity, scopes: string[], approve?: (r: string[]) => string[]): Promise<Tokens> {
    const browser = ctx.userBrowser();
    browser.approve = approve;
    const tokens = await c.oauth.signIn(scopes, browser);
    c.session.accessToken = tokens.accessToken;
    void identity;
    return tokens;
}

export function challengeOf(headers: Record<string, string>): string {
    return headers["www-authenticate"] ?? "(nessuna challenge)";
}
