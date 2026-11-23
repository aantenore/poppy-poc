// Direct Sign-In (spec 4.2) with PKCE and PAR, refresh (4.4), revocation (4.6) and the token
// response checks of 4.7. Tokens and codes stay in this module and the session objects; the trace
// shows them only as "present".
import { createHash } from "node:crypto";
import type { Company } from "./discovery.ts";
import type { AgentHttp } from "./http.ts";
import type { AgentIdentity } from "./identity.ts";
import { randomId, signClientAssertion } from "./signer.ts";

export class SignInError extends Error {
    readonly error: string;
    constructor(error: string, message: string) {
        super(message);
        this.error = error;
    }
}

export type Tokens = { accessToken: string; refreshToken: string; scopes: string[]; expiresIn: number };

const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

// The User's own browser: opens the authorization URL and returns where it was sent back.
export interface UserBrowser {
    authorize(authorizationUrl: string, redirectUri: string): Promise<string>;
}

export class OAuthClient {
    private identity: AgentIdentity;
    private company: Company;
    private http: AgentHttp;

    constructor(identity: AgentIdentity, company: Company, http: AgentHttp) {
        this.identity = identity;
        this.company = company;
        this.http = http;
        if (!company.issuer || !company.asMetadata) throw new SignInError("no_issuer", "the Company offers no sign-in");
        if (company.document.auth?.disabled === true) throw new SignInError("disabled", "the Company turned sign-in off");
    }

    private get meta(): Record<string, any> {
        return this.company.asMetadata!;
    }

    private async assertion(): Promise<Record<string, string>> {
        return {
            client_id: this.identity.clientId,
            client_assertion_type: ASSERTION_TYPE,
            client_assertion: await signClientAssertion(this.identity.clientId, this.company.issuer!, this.identity.key),
        };
    }

    private token(form: Record<string, string>) {
        return this.http.send("POST", this.meta.token_endpoint, { form, credentials: { clientAssertion: "presente" } });
    }

    async signIn(scopes: string[], browser: UserBrowser): Promise<Tokens> {
        if (!(this.meta.grant_types_supported ?? []).includes("authorization_code")) throw new SignInError("unsupported", "no Direct Sign-In");
        const verifier = randomId(32);
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const state = randomId(16);
        const redirectUri = (this.identity.metadata().redirect_uris as string[])[0];
        const params: Record<string, string> = {
            response_type: "code",
            client_id: this.identity.clientId,
            redirect_uri: redirectUri,
            scope: scopes.join(" "),
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
            prompt: "consent", // 4.2: the redirect may not come back to the device that opened the URL
        };
        let authorizationUrl: string;
        if (this.meta.pushed_authorization_request_endpoint) {
            // 4.2: use PAR whenever the metadata lists it.
            const par = await this.http.send("POST", this.meta.pushed_authorization_request_endpoint, {
                form: { ...params, ...(await this.assertion()) },
                credentials: { clientAssertion: "presente" },
            });
            const body = par.json as { request_uri?: string; error?: string; error_description?: string };
            if (par.status !== 201 || !body.request_uri) throw new SignInError(body.error ?? "par_failed", body.error_description ?? `PAR HTTP ${par.status}`);
            authorizationUrl = `${this.meta.authorization_endpoint}?${new URLSearchParams({ client_id: this.identity.clientId, request_uri: body.request_uri })}`;
        } else {
            authorizationUrl = `${this.meta.authorization_endpoint}?${new URLSearchParams(params)}`;
        }

        const callback = new URL(await browser.authorize(authorizationUrl, redirectUri));
        // 4.2 / RFC 9207: iss must be the issuer the sign-in started with, also on errors.
        if (callback.searchParams.get("iss") !== this.company.issuer) throw new SignInError("iss_mismatch", "iss in the redirect isn't the Company's issuer");
        if (callback.searchParams.get("state") !== state) throw new SignInError("state_mismatch", "state mismatch");
        const error = callback.searchParams.get("error");
        if (error) throw new SignInError(error, callback.searchParams.get("error_description") ?? error);
        const code = callback.searchParams.get("code");
        if (!code) throw new SignInError("no_code", "no code in the redirect");

        const res = await this.token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, ...(await this.assertion()) });
        return this.parse(res, scopes);
    }

    async refresh(refreshToken: string, opts: { resource?: string; scopes?: string[] } = {}): Promise<Tokens> {
        const form: Record<string, string> = { grant_type: "refresh_token", refresh_token: refreshToken, ...(await this.assertion()) };
        if (opts.resource) form.resource = opts.resource;
        if (opts.scopes) form.scope = opts.scopes.join(" ");
        const res = await this.token(form);
        const t = await this.parse(res, opts.scopes);
        // 4.4: keep the old refresh token when the response has no new one.
        return { ...t, refreshToken: t.refreshToken || refreshToken };
    }

    async revoke(refreshToken: string): Promise<number> {
        const res = await this.http.send("POST", this.meta.revocation_endpoint, {
            form: { token: refreshToken, token_type_hint: "refresh_token", ...(await this.assertion()) },
            credentials: { clientAssertion: "presente" },
        });
        return res.status;
    }

    private async parse(res: Awaited<ReturnType<AgentHttp["send"]>>, requested?: string[]): Promise<Tokens> {
        const b = res.json as Record<string, any>;
        if (res.status !== 200 || !b?.access_token) throw new SignInError(b?.error ?? "token_failed", b?.error_description ?? `token HTTP ${res.status}`);
        // 4.7: scope is left out only when exactly the requested scopes were granted.
        const scopes = typeof b.scope === "string" ? b.scope.split(" ").filter(Boolean) : (requested ?? []);
        return { accessToken: b.access_token, refreshToken: b.refresh_token ?? "", scopes, expiresIn: Number(b.expires_in ?? 0) };
    }
}
