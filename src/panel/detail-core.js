// Detail of one interaction, pure part: explanation from explanations.json, status meaning, the
// origin of each field (Poppy, standard, Aurora), "copy as curl" with placeholders, and the calls
// tied to it (a 401, the sign-in it caused, the retry). Reads only what the trace recorded, which
// is already redacted; no call is made again.

// Field names by origin: Personal Agent Protocol, existing standards (OAuth, HTTP, MCP), or chosen
// by Aurora.
const POPPY = new Set(["poppy-session", "poppy-version", "poppy-extensions", "poppy_dlg", "sid", "agent_id", "protocol_version", "organization", "scope_hints", "changes", "personal_data", "apis", "web", "protected_resources", "description", "auth", "domain", "scopes", "url"]);
const STD = new Set(["authorization", "www-authenticate", "access_token", "refresh_token", "token_type", "expires_in", "scope", "scopes_supported", "iss", "aud", "iat", "exp", "nbf", "jti", "sub", "htm", "htu", "ath", "kid", "alg", "typ", "cnf", "client_id", "client_assertion", "client_assertion_type", "code", "code_verifier", "code_challenge", "code_challenge_method", "state", "redirect_uri", "request_uri", "response_type", "prompt", "resource", "authorization_servers", "issuer", "method", "id", "accept", "content-type", "cache-control", "retry-after", "location", "set-cookie", "cookie", "idempotency-key", "idempotent-replayed", "allow", "openapi", "servers", "paths", "error", "error_description", "grant_type", "token_endpoint", "revocation_endpoint", "authorization_endpoint", "grant_types_supported", "content", "type", "text", "name", "$ref", "authorization_response_iss_parameter_supported", "authorizationcode", "authorizationurl", "claim_types_supported", "claims_parameter_supported", "claims_supported", "client_id_metadata_document_supported", "code_challenge_methods_supported", "components", "end_session_endpoint", "example", "flows", "format", "get", "id_token_signing_alg_values_supported", "in", "info", "introspection_endpoint", "jwks_uri", "operationid", "parameters", "post", "properties", "pushed_authorization_request_endpoint", "query", "realm", "refreshurl", "request_uri_parameter_supported", "requestbody", "required", "resource_metadata", "response_modes_supported", "response_types_supported", "responses", "schema", "schemas", "security", "securityschemes", "subject_types_supported", "summary", "title", "token_endpoint_auth_methods_supported", "token_endpoint_auth_signing_alg_values_supported", "tokenurl", "version", "jwk", "kty", "crv", "x", "y", "enum", "minimum", "maximum", "default"]);

// Fields MCP defines (JSON-RPC messages, initialize, tool calls and results).
const MCP = new Set(["jsonrpc", "params", "arguments", "result", "structuredcontent", "iserror", "protocolversion", "capabilities", "clientinfo", "serverinfo", "mcp-protocol-version", "mcp-session-id", "tools", "inputschema", "listchanged"]);

// Every name the origin map knows, by origin (the glossary must explain each one: test/panel).
export const ORIGIN_FIELDS = { poppy: [...POPPY], std: [...STD], mcp: [...MCP] };

export function originOf(name) {
    const k = String(name).toLowerCase();
    return POPPY.has(k) ? "poppy" : MCP.has(k) ? "mcp" : STD.has(k) ? "std" : "company";
}

const HIDDEN = /\[redacted · ([^·\]]+) · (\d+) characters\]/;

// "[redacted · access token · 43 characters]" → { kind, length }; anything else → null.
export function hiddenValue(v) {
    const m = typeof v === "string" ? v.match(new RegExp(`^${HIDDEN.source}$`)) : null;
    return m ? { kind: m[1], length: Number(m[2]) } : null;
}

function get(obj, path) {
    return path.split(".").reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

function matches(when, call) {
    const path = new URL(call.url).pathname;
    if (when.path && !new RegExp(when.path).test(path)) return false;
    if (when.method && when.method !== call.method) return false;
    if (when.status !== undefined && when.status !== call.status) return false;
    if (when.fields && !Object.entries(when.fields).every(([k, re]) => get(call, k) !== undefined && new RegExp(re).test(String(get(call, k))))) return false;
    return true;
}

const linkOf = (content, r) => (r.url ? r.url : r.rfc ? `${content.rfc}${r.rfc}` : `${content.spec}${r.spec ? `#${r.spec}` : ""}`);

// What happens, why, what it enables, and where it is written.
export function explain(content, ref) {
    const pick = ref.kind === "audit" ? content.audit.find((r) => new RegExp(r.when.action).test(ref.data.action ?? "")) : ref.kind === "call" ? content.calls.find((r) => matches(r.when, ref.data)) : undefined;
    if (!pick) return undefined;
    return { title: pick.title, what: pick.what, why: pick.why, enables: pick.enables, refs: (pick.refs ?? []).map((r) => ({ label: r.label, href: linkOf(content, r) })) };
}

export function statusMeaning(content, call) {
    const base = content.status[String(call.status)] ?? String(call.status);
    const err = call.responseBody && typeof call.responseBody === "object" ? call.responseBody.error : undefined;
    return typeof err === "string" && call.status !== 200 ? `${base} (${err})` : base;
}

// ---- copy as curl ----------------------------------------------------------------------------

// Our placeholders travel between two NUL markers, which recorded text never contains, so a
// "${HOME}" written by a user or the shop stays literal text.
const MARK = "\u0000";
const placeholder = (kind) => `${MARK}${kind.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "")}${MARK}`;
const unhide = (s) => String(s).replaceAll(MARK, "").replace(new RegExp(HIDDEN.source, "g"), (_m, kind) => placeholder(kind));
const PLACEHOLDER = new RegExp(`${MARK}([A-Z0-9_]+)${MARK}`, "g");
const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
// One shell word: recorded text in single quotes (nothing in it is expanded, whatever the shop or
// a user wrote), our own placeholders as "${NAME}" so the shell fills them in.
function arg(s) {
    const parts = [];
    let last = 0;
    for (const m of s.matchAll(PLACEHOLDER)) {
        if (m.index > last) parts.push(sq(s.slice(last, m.index)));
        parts.push(`"\${${m[1]}}"`);
        last = m.index + m[0].length;
    }
    if (last < s.length || !parts.length) parts.push(sq(s.slice(last)));
    return parts.join("");
}

// A curl command for the recorded request. Every secret is a ${PLACEHOLDER} to fill in.
export function curlFor(call) {
    const lines = [`curl -X ${arg(call.method)} ${arg(unhide(call.url))}`];
    for (const [k, v] of Object.entries(call.requestHeaders ?? {})) {
        let value = unhide(v);
        if (k === "poppy-session") value = placeholder("POPPY_SESSION");
        lines.push(`-H ${arg(`${k}: ${value}`)}`);
    }
    const body = call.requestBody;
    const type = call.requestHeaders?.["content-type"] ?? "";
    if (body !== undefined && /x-www-form-urlencoded/.test(type)) {
        for (const [k, v] of Object.entries(body)) for (const one of [].concat(v)) lines.push(`--data-urlencode ${arg(`${k}=${k === "client_assertion" ? placeholder("CLIENT_ASSERTION") : unhide(one)}`)}`);
    } else if (body !== undefined) {
        lines.push(`--data ${arg(unhide(JSON.stringify(body)))}`);
    }
    return lines.join(" \\\n  ");
}

// ---- calls tied together -------------------------------------------------------------------

const SIGN_IN = /^\/(request|auth|interaction|token)(\/|$)|\/login$|\/confirm$/;
const pathOf = (c) => new URL(c.url).pathname;
const refused = (c) => c.status === 401 || c.status === 403;
const ok = (c) => typeof c.status === "number" && c.status < 400;

const signInStep = (c) => SIGN_IN.test(pathOf(c)) || c.actor === "Marta's browser";
const sameRequest = (a, b) => a.method === b.method && pathOf(a) === pathOf(b);

// The refusal whose story a call belongs to: itself, or an earlier 401/403 followed only by
// sign-in steps up to this call (a sign-in step, or the same request retried).
function storyStart(calls, at) {
    const c = calls[at];
    if (refused(c) && !signInStep(c)) return at;
    for (let i = at - 1; i >= 0; i--) {
        const p = calls[i];
        if (refused(p) && !signInStep(p)) return signInStep(c) || sameRequest(p, c) ? i : -1;
        if (!signInStep(p)) return -1;
    }
    return -1;
}

// Rows to highlight for the selected one: its own request and reply, the internal calls it caused,
// and, around a refusal, the sign-in it led to and the retry that worked.
export function relatedIndexes(queue, index) {
    const sel = queue[index];
    if (!sel || sel.ref.kind === "chat") return [];
    const calls = [];
    for (const b of queue) if (b.ref.kind === "call" && !calls.includes(b.ref.data)) calls.push(b.ref.data);
    let chain = [];
    if (sel.ref.kind === "call") {
        const at = calls.indexOf(sel.ref.data);
        const start = storyStart(calls, at);
        if (start < 0) chain = [sel.ref.data];
        else {
            const first = calls[start];
            chain = [first];
            for (const n of calls.slice(start + 1)) {
                if (sameRequest(n, first)) {
                    chain.push(n);
                    if (ok(n)) break;
                } else if (signInStep(n)) chain.push(n);
                else break;
            }
        }
    } else {
        // An internal call belongs to the agent's request that carried the same request id.
        const owner = calls.find((c) => c.credentials?.sessionJwt?.claims?.jti === sel.ref.data.requestId);
        if (owner) chain = [owner];
    }
    const jtis = new Set(chain.map((c) => c.credentials?.sessionJwt?.claims?.jti).filter(Boolean));
    const out = [];
    queue.forEach((b, i) => {
        if (b === sel || (b.ref.kind === "call" && chain.includes(b.ref.data)) || (b.ref.kind === "audit" && b.ref.data.requestId && jtis.has(b.ref.data.requestId))) out.push(i);
    });
    return out;
}

// A tooltip's content from glossary.json. `tip`: "term:<field>" (a header, JSON key or claim; its
// origin comes from originOf), "badge:<credential>", "phase:<id>" or "actor:<id>". `title`: the
// words shown on screen, for the last three. Unknown: null.
export function glossaryEntry(glossary, tip, title) {
    const s = String(tip ?? "");
    const at = s.indexOf(":");
    if (at < 0) return null;
    const kind = s.slice(0, at);
    const key = s.slice(at + 1);
    const refOf = (r) => (r ? { label: r.label, href: linkOf(glossary, r) } : undefined);
    if (kind === "term") {
        const e = glossary.terms?.[key.toLowerCase()];
        return e ? { title: key, origin: originOf(key), text: e.text, ref: refOf(e.ref) } : null;
    }
    if (kind === "endpoint" || kind === "method") {
        const [i, method] = key.split(":");
        const e = glossary.endpoints?.[Number(i)];
        if (!e) return null;
        const text = kind === "method" ? (e.methods?.[method] ?? e.text) : e.text;
        return { title: kind === "method" ? `${method} ${e.path}` : (title ?? e.path), origin: e.origin, text, ref: refOf(e.ref) };
    }
    if (kind === "value") {
        const e = glossary.values?.[key];
        return e ? { title: key, origin: valueOrigin(e), text: e.text, ref: refOf(e.ref) } : null;
    }
    const list = { badge: glossary.badges, phase: glossary.phases, actor: glossary.actors }[kind];
    const e = list?.[key];
    return e ? { title: title ?? key, text: e.text, ref: refOf(e.ref) } : null;
}

// Where a value's meaning comes from, by its entry: Aurora's own words, a Poppy section, MCP or another standard.
function valueOrigin(e) {
    if (/^Chosen by Aurora/.test(e.text)) return "company";
    if (e.ref?.spec !== undefined) return "poppy";
    return /modelcontextprotocol/.test(e.ref?.url ?? "") ? "mcp" : "std";
}

// A string value split into parts, the ones with a protocol meaning marked for a tooltip
// (glossary.values): the whole string ("poppy-session+jwt", "insufficient_scope"), each word of a
// list ("orders:read orders:create"), or, with `inText`, each token of a header such as
// WWW-Authenticate. Anything else is one plain part.
export function valueParts(glossary, s, inText = false) {
    const values = glossary?.values ?? {};
    const str = String(s);
    if (Object.hasOwn(values, str)) return [{ text: str, tip: `value:${str}` }];
    const TOKEN = /^[\w:+./-]+$/;
    let parts;
    if (inText) parts = str.split(/([\w:+./-]+)/);
    // A list only when every word is a known value (a scope list), never prose.
    else if (/\s/.test(str.trim()) && str.trim().split(/\s+/).every((t) => Object.hasOwn(values, t))) parts = str.split(/(\s+)/);
    else return [{ text: str }];
    const out = parts.filter((p) => p !== "").map((p) => (TOKEN.test(p) && Object.hasOwn(values, p) ? { text: p, tip: `value:${p}` } : { text: p }));
    return out.some((p) => p.tip) ? out : [{ text: str }];
}

// Which participant a host belongs to ("gateway", "login", "agent"), from the panel's /api/config.
export function hostRoles(config) {
    const roles = {};
    for (const b of config?.brands ?? []) roles[String(b.domain).toLowerCase()] = "gateway";
    if (config?.issuer) roles[new URL(config.issuer).host.toLowerCase()] = "login";
    for (const a of config?.agents ?? []) roles[String(a).toLowerCase()] = "agent";
    return roles;
}

// The glossary endpoint a URL points to: its index in glossary.endpoints, or -1. `url` may be
// relative to `base` (a Location header); `role` names the host directly (an internal service).
export function endpointIndex(glossary, roles, url, base, role) {
    let host = role;
    let path = url;
    if (!role) {
        try {
            const u = new URL(url, base);
            host = roles[u.host.toLowerCase()];
            path = u.pathname;
        } catch {
            return -1;
        }
    }
    path = String(path).split("?")[0];
    if (!host) return -1;
    return (glossary.endpoints ?? []).findIndex((e) => e.host === host && new RegExp(`^${e.path.replace(/[.+?^$()|[\]\\]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+")}/?$`).test(path));
}
