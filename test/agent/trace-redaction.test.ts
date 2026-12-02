// What reaches the panel: no token, code, verifier, password or cookie value, ever. JWTs are shown
// decoded with the signature hidden; other secrets only as kind and length.
import { describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { describeRequest, keepHeaders, redactBody, redactUrl } from "../../src/agent/trace.ts";

const SECRETS = {
    accessToken: "AT-9f8e7d6c5b4a39281706f5e4d3c2b1a0ZZ",
    refreshToken: "RT-0a1b2c3d4e5f60718293a4b5c6d7e8f9YY",
    code: "CODE-abcdef0123456789XX",
    verifier: "VERIFIER-0123456789abcdefghijklmnopqrstuvWW",
    password: "Sup3r-Secret!",
    cookie: "sid=COOKIE-77aa88bb99cc",
};

async function jwt(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
    const { privateKey } = await generateKeyPair("ES256");
    return new SignJWT(claims).setProtectedHeader({ alg: "ES256", typ: "poppy-session+jwt", ...header }).sign(privateKey);
}

describe("what the panel receives", () => {
    it("never contains a secret value, only its kind and length", async () => {
        const dlg = await jwt({ iss: "https://demo-agent.localhost/agent.json", sub: "usr_1" }, { typ: "poppy-delegation+jwt" });
        const session = await jwt({ sid: "s1", htm: "POST", htu: "https://aurora-outdoor.localhost/api/v1/orders", jti: "j1" }, { poppy_dlg: dlg });
        const assertion = await jwt({ iss: "https://demo-agent.localhost/agent.json", aud: "https://login.aurora-group.localhost" }, { typ: "JWT" });
        const form = { grant_type: "authorization_code", code: SECRETS.code, code_verifier: SECRETS.verifier, client_assertion: assertion, client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" };
        const req = describeRequest({ "poppy-session": session, authorization: `Bearer ${SECRETS.accessToken}`, cookie: SECRETS.cookie, accept: "application/json" }, form);
        const served = JSON.stringify({
            ...req,
            requestBody: redactBody(form),
            login: redactBody({ username: "marta", password: SECRETS.password }),
            responseBody: redactBody({ access_token: SECRETS.accessToken, refresh_token: SECRETS.refreshToken, token_type: "Bearer", error: { code: -32600 } }),
            url: redactUrl(`https://demo-agent.localhost/callback?code=${SECRETS.code}&state=xyz`),
            responseHeaders: keepHeaders({ location: `https://demo-agent.localhost/callback?code=${SECRETS.code}&state=xyz`, "set-cookie": `__Host-s=${SECRETS.cookie}; Path=/; Secure` }),
        });
        for (const v of Object.values(SECRETS)) expect(served).not.toContain(v);
        // No JWT signature either: the signature is the last segment.
        for (const t of [session, assertion, dlg]) expect(served).not.toContain(t.split(".")[2]);
        expect(served).toContain(`[redacted · access token · ${SECRETS.accessToken.length} characters]`);
        expect(served).toContain(`[redacted · authorization code · ${SECRETS.code.length} characters]`);
        expect(served).toContain(`[redacted · password · ${SECRETS.password.length} characters]`);
        expect(served).toContain('"code":-32600'); // a number named "code" is not a secret
    });

    it("keeps the JWTs readable: header and claims decoded, signature hidden", async () => {
        const dlg = await jwt({ sub: "usr_1" }, { typ: "poppy-delegation+jwt" });
        const session = await jwt({ sid: "s1", htm: "GET", jti: "j9" }, { poppy_dlg: dlg });
        const { credentials, requestHeaders } = describeRequest({ "poppy-session": session }, undefined);
        expect(credentials.sessionJwt?.claims).toMatchObject({ sid: "s1", htm: "GET", jti: "j9" });
        expect(credentials.sessionJwt?.header).toMatchObject({ alg: "ES256", typ: "poppy-session+jwt" });
        expect(credentials.delegation?.claims).toMatchObject({ sub: "usr_1" });
        expect(requestHeaders["poppy-session"]).toMatch(/^eyJ.{9}…\[signature redacted\]$/);
        expect(String(credentials.sessionJwt?.header.poppy_dlg)).toMatch(/…\[signature redacted\]$/);
    });
});
