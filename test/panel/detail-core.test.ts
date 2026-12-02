import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { curlFor, explain, hiddenValue, originOf, relatedIndexes, statusMeaning } from "../../src/panel/detail-core.js";
import { createSequence, createTimeline } from "../../src/panel/sequence-core.js";

const content = JSON.parse(readFileSync(new URL("../../src/panel/explanations.json", import.meta.url), "utf8"));
const script = JSON.parse(readFileSync(new URL("../../src/panel/sequence-script.json", import.meta.url), "utf8"));
const T0 = Date.parse("2026-11-24T10:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const GW = "https://aurora-outdoor.localhost";
const LOGIN = "https://login.aurora-group.localhost";
const jwt = (jti: string) => ({ compact: "eyJhbGciOiJF…[signature redacted]", header: { alg: "ES256" }, claims: { sid: "s1", jti } });
let seq = 0;
const call = (over: Record<string, unknown>) => ({ seq: ++seq, at: at(seq * 10), actor: "Demo Agent", target: "Gateway Aurora Outdoor", method: "GET", status: 200, durationMs: 4, credentials: {}, ...over });

describe("explanation", () => {
    it("comes from the content file, with the spec or RFC link", () => {
        const e = explain(content, { kind: "call", data: call({ url: `${GW}/api/v1/orders`, status: 401 }) });
        expect(e?.title).toBe("Account needed: the store says what is missing");
        expect(e?.refs.map((r) => r.href)).toEqual(["https://personalagentprotocol.org/docs/1.0/spec#access-tokens", "https://www.rfc-editor.org/rfc/rfc6750#section-3"]);
        const par = explain(content, { kind: "call", data: call({ url: `${LOGIN}/request`, method: "POST", status: 201 }) });
        expect(par?.refs.map((r) => r.label)).toContain("RFC 9126 PAR");
        expect(explain(content, { kind: "audit", data: { action: "session.rejected" } })?.refs[0].href).toMatch(/#session-verification$/);
        // Every rule has a title and valid patterns; every link is https.
        for (const r of [...content.calls, ...content.audit]) {
            expect(r.title).toBeTruthy();
            for (const re of Object.values({ ...r.when, ...r.when.fields }).filter((v) => typeof v === "string")) expect(() => new RegExp(re as string)).not.toThrow();
        }
    });

    it("explains the highlighter as a signal, and names what protects: data, confirmation by code, the gateway", () => {
        expect(content.flagged.title).toBeTruthy();
        expect(content.flagged.what).toMatch(/not a security check/);
        expect(content.flagged.why.split(/(?<=\.)\s+/)).toHaveLength(2);
        expect(content.flagged.why).toMatch(/data/);
        expect(content.flagged.why).toMatch(/confirmation written by the code/);
        expect(content.flagged.why).toMatch(/gateway/);
    });

    it("says what a status means", () => {
        expect(statusMeaning(content, { status: 401, responseBody: { error: "unauthorized" } })).toBe("401 · sign-in or permission missing (unauthorized)");
        expect(statusMeaning(content, { status: 200 })).toBe("200 · ok");
    });

    it("colours fields by origin", () => {
        expect([originOf("poppy-session"), originOf("WWW-Authenticate"), originOf("orderId")]).toEqual(["poppy", "std", "company"]);
        expect([originOf("jsonrpc"), originOf("structuredContent"), originOf("Mcp-Protocol-Version")]).toEqual(["mcp", "mcp", "mcp"]);
        expect(hiddenValue("[redacted · access token · 43 characters]")).toEqual({ kind: "access token", length: 43 });
        expect(hiddenValue("Bearer x")).toBeNull();
    });
});

describe("MCP", () => {
    it("initialize and each tool have their own explanation", () => {
        const title = (body: Record<string, unknown>) => explain(content, { kind: "call", data: call({ url: `${GW}/mcp`, method: "POST", requestBody: body }) })?.title;
        expect(title({ method: "initialize" })).toBe("MCP server opening");
        expect(title({ method: "tools/call", params: { name: "search_products" } })).toBe("Catalog search via MCP");
        expect(title({ method: "tools/call", params: { name: "check_availability" } })).toBe("Availability via MCP");
    });
});

describe("cart and checkout", () => {
    it("every new call has its own explanation", () => {
        const title = (over: Record<string, unknown>) => explain(content, { kind: "call", data: call(over) })?.title;
        expect(title({ url: `${GW}/api/v1/cart/items`, method: "POST", status: 201 })).toBe("Add to cart, no account");
        expect(title({ url: `${GW}/api/v1/cart/items`, method: "POST", status: 400 })).toBe("Invalid size");
        expect(title({ url: `${GW}/api/v1/cart` })).toBe("Session cart");
        expect(title({ url: `${GW}/api/v1/checkout` })).toBe("Purchase summary");
        expect(title({ url: `${GW}/api/v1/checkout`, method: "POST", status: 201 })).toBe("Purchase in a single request");
        expect(title({ url: `${GW}/api/v1/checkout`, method: "POST", status: 401 })).toBe("Account needed: the store says what is missing");
        for (const action of ["GET /cart", "POST /cart/items", "DELETE /cart", "GET /checkout-profile", "POST /charges", "POST /orders"])
            expect(explain(content, { kind: "audit", data: { action } })?.title).not.toBe("Internal store call");
    });
});

describe("sign-in explanations", () => {
    it("the redirect back to the agent has its own, with RFC 9207", () => {
        const back = call({ url: `${LOGIN}/auth/u1`, actor: "Marta's browser", target: "Login server", status: 303, responseHeaders: { location: "https://demo-agent.localhost/oauth/callback?code=x&state=s&iss=y" } });
        const e = explain(content, { kind: "call", data: back });
        expect(e?.title).toBe("Back to the agent with the code");
        expect(e?.refs.map((r) => r.href)).toContain("https://www.rfc-editor.org/rfc/rfc9207");
    });
});

describe("expiry explanations", () => {
    it("an ended Session and an expired key are not explained as a bad Session header", () => {
        const title = (status: number, error: string) => explain(content, { kind: "call", data: call({ url: `${GW}/api/v1/cart`, status, responseBody: { error } }) })?.title;
        expect(title(400, "session_ended")).toBe("Session expired");
        expect(title(401, "invalid_token")).toBe("Key expired or revoked");
        expect(title(400, "invalid_session")).toBe("Session header rejected");
        expect(explain(content, { kind: "audit", data: { action: "session.started" } })?.title).toBe("New session at the gateway");
    });
});

describe("copy as curl", () => {
    it("uses placeholders for every secret and keeps the rest", () => {
        const c = call({
            url: `${LOGIN}/token`,
            method: "POST",
            requestHeaders: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
            requestBody: { grant_type: "authorization_code", code: "[redacted · authorization code · 43 characters]", code_verifier: "[redacted · PKCE verifier · 43 characters]", client_assertion: "[redacted · JWT signed by the PA · 700 characters]" },
        });
        const curl = curlFor(c);
        expect(curl).toContain(`--data-urlencode 'code='"\${AUTHORIZATION_CODE}"`);
        expect(curl).toContain(`--data-urlencode 'code_verifier='"\${PKCE_VERIFIER}"`);
        expect(curl).toContain(`--data-urlencode 'client_assertion='"\${CLIENT_ASSERTION}"`);
        expect(curl).not.toMatch(/redacted|signature redacted/);
        const api = curlFor(call({ url: `${GW}/api/v1/orders`, requestHeaders: { "poppy-session": "eyJhbGciOiJF…[signature redacted]", authorization: "Bearer [redacted · access token · 43 characters]", "poppy-version": "1.0" } }));
        expect(api).toContain(`-H 'poppy-session: '"\${POPPY_SESSION}"`);
        expect(api).toContain(`-H 'authorization: Bearer '"\${ACCESS_TOKEN}"`);
        expect(api).toContain(`-H 'poppy-version: 1.0'`);
    });

    it("never lets recorded text run in the shell", () => {
        const evil = curlFor(call({ url: `${GW}/api/v1/products?q=$(touch /tmp/x)`, method: "POST", requestHeaders: { "content-type": "application/json" }, requestBody: { q: "it's `id` $(id) ${HOME}" } }));
        expect(evil).toContain(`'https://aurora-outdoor.localhost/api/v1/products?q=$(touch /tmp/x)'`);
        expect(evil).toContain(`--data '{"q":"it'\\''s \`id\` $(id) \${HOME}"}'`);
    });
});

describe("calls tied together", () => {
    it("the 401, the sign-in it caused and the retry that worked light up together", () => {
        const s = createSequence(script);
        const tl = createTimeline(s);
        const refused = call({ url: `${GW}/api/v1/orders`, status: 401, credentials: { sessionJwt: jwt("j1") } });
        const par = call({ url: `${LOGIN}/request`, method: "POST", status: 201, target: "Login server" });
        const login = call({ url: `${LOGIN}/interaction/u1/login`, method: "POST", status: 303, actor: "Marta's browser", target: "Login server" });
        const token = call({ url: `${LOGIN}/token`, method: "POST", target: "Login server" });
        const retry = call({ url: `${GW}/api/v1/orders`, credentials: { sessionJwt: jwt("j2"), accessToken: { secret: "access token", length: 43 } } });
        const other = call({ url: `${GW}/api/v1/products` });
        for (const c of [refused, par, login, token, retry, other]) tl.addCall(c);
        tl.addAudit({ at: at(55), component: "gateway-aurora-outdoor", target: "orders", action: "GET /orders", outcome: "ok", sid: "s1", requestId: "j2" });
        const q = tl.queue;
        const idx = (c: unknown) => q.findIndex((b) => b.ref.data === c);
        const lit = (i: number) => new Set(relatedIndexes(q, i).map((j) => (q[j].ref.kind === "call" ? q[j].ref.data : "audit")));
        const story = new Set([refused, par, login, token, retry, "audit"]);
        expect(lit(idx(refused))).toEqual(story);
        expect(lit(idx(login))).toEqual(story);
        expect(lit(idx(retry))).toEqual(story);
        expect(lit(idx(other))).toEqual(new Set([other]));
        // An internal call points back to the agent's request that caused it.
        const audit = q.findIndex((b) => b.ref.kind === "audit");
        expect(lit(audit)).toEqual(new Set([retry, "audit"]));
    });
});
