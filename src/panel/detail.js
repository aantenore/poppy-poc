// Detail of one interaction, in a modal over the diagram: explanation, request, response,
// credentials and the calls tied to it. Everything comes from what was already recorded (and
// redacted before it left the server); nothing is sent again. Esc, the ✕ or a click outside
// closes it; ← and → move to the previous or next interaction.
import { curlFor, endpointIndex, explain, hiddenValue, hostRoles, originOf, relatedIndexes, statusMeaning, valueParts } from "./detail-core.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dialog = $("#detail");
let content;
let glossary; // glossary.json: which values have a protocol meaning (tooltip.js shows it)
let roles = {}; // host → "gateway" | "login" | "agent", from /api/config
let current = null; // beat index
let tab = "explain";
let opener = null;

const seq = () => window.sequence;
const beat = (i) => seq().queue()[i];

// ---- formatting ------------------------------------------------------------------------------

const ORIGIN_LABEL = { poppy: "Poppy", std: "standard (OAuth, HTTP)", mcp: "existing standard: MCP", company: "chosen by Aurora" };
const originLegend = () => `<p class="origins">Field origin: ${Object.entries(ORIGIN_LABEL).map(([k, v]) => `<span class="o-${k}">${esc(v)}</span>`).join(" · ")}</p>`;
// A field name that explains itself (tooltip.js): focusable, with its glossary key.
const tipAttrs = (k) => ` tabindex="0" data-tip="term:${esc(k)}"`;
const secretChip = (h) => `<span class="secret" title="Value never shown">redacted · ${esc(h.kind)} · ${h.length} characters</span>`;

function value(v) {
    const h = hiddenValue(v);
    if (h) return secretChip(h);
    if (typeof v === "string" && /…\[signature redacted\]$/.test(v)) return `<span class="str">"${esc(v.replace(/…\[signature redacted\]$/, ""))}…"</span> <span class="secret">signature redacted</span>`;
    if (typeof v === "string" && /^https:\/\//.test(v) && endpointAt(v) >= 0) return `<span class="str">"${urlTip(v, endpointAt(v))}"</span>`;
    if (typeof v === "string") return `<span class="str">${marked(v, false, true)}</span>`;
    if (typeof v === "number") return `<span class="num">${v}</span>`;
    if (typeof v === "boolean" || v === null) return `<span class="lit">${String(v)}</span>`;
    return esc(String(v));
}

// A header value as sent: plain text, secrets as chips.
function plain(v) {
    if (hiddenValue(v) || /…\[signature redacted\]$/.test(v)) return value(v);
    return esc(String(v)).replace(/\[redacted · ([^·\]]+) · (\d+) characters\]/g, (_m, kind, n) => secretChip({ kind, length: Number(n) }));
}

// A header value with its protocol tokens marked (WWW-Authenticate, Authorization) and secrets as chips.
function markedHeader(v) {
    return String(v)
        .split(/(\[redacted · [^·\]]+ · \d+ characters\])/)
        .map((piece) => (hiddenValue(piece) ? secretChip(hiddenValue(piece)) : marked(piece, true, false)))
        .join("");
}

// A string with its protocol values ("insufficient_scope", "poppy-session+jwt", scope names) marked
// for a tooltip; `quoted`: as a JSON string. Strings JSON would escape stay as they are.
function marked(s, inText, quoted) {
    const parts = glossary && (inText || !/["\\\u0000-\u001f]/.test(s)) ? valueParts(glossary, s, inText) : [{ text: s }];
    if (parts.length === 1 && !parts[0].tip) return esc(quoted ? JSON.stringify(s) : s);
    const body = parts.map((p) => (p.tip ? `<span class="term val" tabindex="0" data-tip="${esc(p.tip)}">${esc(p.text)}</span>` : esc(p.text))).join("");
    return quoted ? `"${body}"` : body;
}

// JSON with indentation, keys coloured by origin, secrets as grey chips.
function json(v, indent = 0) {
    const pad = "  ".repeat(indent);
    if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${pad}  ${json(x, indent + 1)}`).join(",\n")}\n${pad}]` : "[]";
    if (v && typeof v === "object") {
        const keys = Object.keys(v);
        return keys.length ? `{\n${keys.map((k) => `${pad}  <span class="key term o-${originOf(k)}"${tipAttrs(k)}>"${esc(k)}"</span>: ${json(v[k], indent + 1)}`).join(",\n")}\n${pad}}` : "{}";
    }
    return value(v);
}

function code(v, raw) {
    const text = typeof v === "string" ? esc(v) : json(v);
    return `<div class="code"><button type="button" class="copy" data-copy="${esc(raw ?? (typeof v === "string" ? v : JSON.stringify(v, null, 2)))}">Copy</button><pre>${text}</pre></div>`;
}

// The glossary endpoint a URL points to (-1: none). `base` resolves a relative URL (Location).
const endpointAt = (url, base, role) => (glossary ? endpointIndex(glossary, roles, url, base, role) : -1);
// A URL whose path explains its endpoint on hover or focus.
function urlTip(url, i) {
    const m = String(url).match(/^(https:\/\/[^/?#]+)?([^?#]*)(.*)$/);
    const [, origin = "", path, rest] = m ?? [, "", String(url), ""];
    if (i < 0 || (!path && !origin)) return esc(url);
    return `${esc(origin)}<span class="term url" tabindex="0" data-tip="endpoint:${i}" data-tip-title="${esc(path || "/")}">${esc(path || "/")}</span>${esc(rest)}`;
}
// An internal service call ("GET /products"), explained by the service it reaches.
function internalAction(e) {
    const m = String(e.action).match(/^([A-Z]+) (\/\S*)$/);
    return m ? requestLine(m[1], m[2], undefined, e.target ?? e.component) : esc(e.action);
}

// The request line: the method says what it does on this endpoint, the path what the endpoint is.
function requestLine(method, url, base, role) {
    const i = endpointAt(url, base, role);
    const m = i >= 0 ? `<span class="method term" tabindex="0" data-tip="method:${i}:${esc(method)}">${esc(method)}</span>` : `<span class="method">${esc(method)}</span>`;
    return `${m} ${role ? (i >= 0 ? `<span class="term url" tabindex="0" data-tip="endpoint:${i}" data-tip-title="${esc(url)}">${esc(url)}</span>` : esc(url)) : urlTip(url, i)}`;
}

function headers(h, base) {
    const rows = Object.entries(h ?? {});
    if (!rows.length) return `<p class="muted">No headers recorded.</p>`;
    return `<table class="kv"><tbody>${rows
        .map(([k, v]) => `<tr><th class="o-${originOf(k)}" scope="row"><span class="term"${tipAttrs(k)}>${esc(k)}</span></th><td><code>${k.toLowerCase() === "location" && endpointAt(v, base) >= 0 ? urlTip(v, endpointAt(v, base)) : (glossary?.valueHeaders ?? []).includes(k.toLowerCase()) && !hiddenValue(v) ? markedHeader(v) : plain(v)}</code>${content.headers[k] ? `<div class="why">${esc(content.headers[k])}</div>` : ""}</td></tr>`)
        .join("")}</tbody></table>`;
}

function claims(title, jwt, own = {}) {
    const row = (k, v) => `<tr><th class="o-${originOf(k)}" scope="row"><span class="term"${tipAttrs(k)}>${esc(k)}</span></th><td><code>${value(typeof v === "object" && v !== null ? JSON.stringify(v) : v)}</code>${k === "iat" || k === "exp" || k === "nbf" ? ` <span class="muted">${esc(new Date(Number(v) * 1000).toLocaleTimeString("en-GB"))}</span>` : ""}</td><td class="why">${esc(own[k] ?? content.claims[k] ?? "")}</td></tr>`;
    return `<h3>${esc(title)}</h3><p><code>${value(jwt.compact)}</code></p>
<table class="claims"><thead><tr><th>Field</th><th>Value</th><th>Meaning</th></tr></thead><tbody>
<tr class="sub"><td colspan="3">Header</td></tr>${Object.entries(jwt.header).map(([k, v]) => row(k, v)).join("")}
<tr class="sub"><td colspan="3">Claim</td></tr>${Object.entries(jwt.claims).map(([k, v]) => row(k, v)).join("")}</tbody></table>`;
}

// ---- tabs ------------------------------------------------------------------------------------

function explainTab(b) {
    if (b.ref.kind === "chat") {
        const kinds = { user: "Marta writes to her agent.", reply: "The agent replies to Marta.", consent: "The agent asks Marta for a permission: she decides on the store's page.", confirm: "Before an irreversible action the agent asks for confirmation, with a text written by the code.", error: "The turn stopped because of an engine error.", stopped: "The agent stopped: it reached a safety limit." };
        return `<p class="lead">${esc(kinds[b.chatType] ?? "Chat message.")}</p><blockquote>${esc(b.ref.data.text || b.text)}</blockquote><p class="muted">The chat between Marta and her agent is private: it does not go through the store.</p>`;
    }
    const e = explain(content, b.ref);
    if (!e) return `<p>${esc(b.text)}</p>`;
    return `<p class="lead">${esc(e.title)}</p>
<dl class="explain"><dt>What happens</dt><dd>${esc(e.what)}</dd>${e.why ? `<dt>Why</dt><dd>${esc(e.why)}</dd>` : ""}${e.enables ? `<dt>What it enables</dt><dd>${esc(e.enables)}</dd>` : ""}</dl>
<p class="refs">${e.refs.map((r) => `<a href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">${esc(r.label)} ↗</a>`).join("")}</p>
<p class="say"><span class="muted">In the diagram:</span> ${esc(b.text)}</p>${flaggedNote(b)}`;
}

// The agent's highlighter matched text written for AI assistants in this call's response.
function flaggedNote(b) {
    const f = content.flagged;
    const flag = seq().queue().find((x) => x.ref.data === b.ref.data && x.flag)?.flag;
    if (!f || !flag) return "";
    return `<div class="flag-note"><h3>${esc(f.title)}</h3><p>${esc(f.what)}</p><p>${esc(f.why)}</p></div>`;
}

function requestTab(b) {
    if (b.ref.kind === "audit") {
        const e = b.ref.data;
        const ctx = Object.fromEntries(Object.entries({ sid: e.sid, client_id: e.clientId, user_id: e.userId, account: e.accountId, scopes: e.scopes, request_id: e.requestId }).filter(([, v]) => v !== undefined));
        return `${originLegend()}<p class="url"><b>${esc(e.component)}</b> → <b>${esc(e.target ?? e.component)}</b> · ${internalAction(e)}</p><h3>Signed context passed to the service</h3>${code(ctx)}<p class="muted">The internal service receives neither the session header nor the token: only this context, signed by the gateway and valid for a few seconds.</p>`;
    }
    if (b.ref.kind !== "call") return `<p class="muted">Chat message: no HTTP request.</p>`;
    const c = b.ref.data;
    return `${originLegend()}<p class="url">${requestLine(c.method, c.url)}</p><h3>Header</h3>${headers(c.requestHeaders, c.url)}${c.requestBody !== undefined ? `<h3>Body</h3>${code(c.requestBody)}` : ""}`;
}

function responseTab(b) {
    if (b.ref.kind === "audit") return `<p class="lead">${esc(b.ref.data.outcome)}</p><p>${esc(b.ref.data.detail ?? "")}</p>`;
    if (b.ref.kind !== "call") return `<p class="muted">Chat message: no HTTP response.</p>`;
    const c = b.ref.data;
    return `${originLegend()}<p class="lead status ${c.status === "error" || c.status >= 400 ? "ko" : "ok"}">${esc(statusMeaning(content, c))}</p>${c.error ? `<p>${esc(c.error)}</p>` : ""}<h3>Header</h3>${headers(c.responseHeaders, c.url)}${c.responseBody !== undefined ? `<h3>Body</h3>${code(c.responseBody)}` : ""}`;
}

function credentialsTab(b) {
    if (b.ref.kind === "audit") return `<p>Inside Aurora the gateway signs a context for the service; it is not shown because it is a credential, even if it lasts a few seconds.</p>`;
    if (b.ref.kind !== "call") return `<p class="muted">No credentials: this is the private chat between Marta and her agent.</p>`;
    const cr = b.ref.data.credentials ?? {};
    const parts = [];
    if (cr.sessionJwt) parts.push(claims("Session header (Poppy-Session)", cr.sessionJwt));
    if (cr.delegation) parts.push(claims("Delegation (poppy_dlg)", cr.delegation));
    if (cr.clientAssertion) parts.push(claims("Agent's signature towards the login (client_assertion)", cr.clientAssertion, content.assertionClaims));
    const secrets = [cr.accessToken && { kind: "access token", length: cr.accessToken.length }, cr.cookie && { kind: "cookie", length: cr.cookie.length }].filter(Boolean);
    for (const k of ["code", "code_verifier", "password", "refresh_token", "access_token"]) {
        for (const src of [b.ref.data.requestBody, b.ref.data.responseBody]) {
            const h = src && typeof src === "object" ? hiddenValue(src[k]) : null;
            if (h) secrets.push(h);
        }
    }
    if (secrets.length) parts.push(`<h3>Secrets</h3><p>${secrets.map(secretChip).join(" ")}</p><p class="muted">Of tokens, codes, verifiers and passwords the panel knows only the type and the length.</p>`);
    return parts.length ? parts.join("") : `<p class="muted">No credentials: public document.</p>`;
}

function relatedTab(b, rel) {
    const others = rel.filter((i) => i !== current);
    const c = b.ref.kind === "call" ? b.ref.data : null;
    const sid = c?.credentials?.sessionJwt?.claims?.sid ?? (b.ref.kind === "audit" ? b.ref.data.sid : undefined);
    const jti = c?.credentials?.sessionJwt?.claims?.jti ?? (b.ref.kind === "audit" ? b.ref.data.requestId : undefined);
    const facts = `<dl class="facts">${c ? `<dt>Duration</dt><dd>${c.durationMs} ms</dd>` : ""}${sid ? `<dt>Session (pseudonymous)</dt><dd><code>${esc(sid)}</code></dd>` : ""}${jti ? `<dt>Request id</dt><dd><code>${esc(jti)}</code></dd>` : ""}<dt>Time</dt><dd>${esc(new Date(b.t).toLocaleTimeString("en-GB"))}</dd></dl>`;
    if (!others.length) return `${facts}<p class="muted">No related calls.</p>`;
    return `${facts}<h3>Related calls</h3><p class="muted">Also highlighted in the diagram.</p><ol class="related">${others
        .map((i) => {
            const r = beat(i);
            return `<li><button type="button" data-goto="${i}"><span class="n">${seq().step(i) ?? ""}</span> ${esc(seq().label(r))}: ${esc(r.text)}${r.outcome ? ` <span class="chip ${r.outcome.ok ? "ok" : "ko"}">${esc(r.outcome.reason || "ok")}</span>` : ""}</button></li>`;
        })
        .join("")}</ol>`;
}

// ---- modal -----------------------------------------------------------------------------------

function render() {
    const b = beat(current);
    if (!b) return;
    const rel = relatedIndexes(seq().queue(), current);
    seq().select(current, rel);
    const n = seq().step(current);
    $("#detail-title").textContent = `${n ? `${n} · ` : ""}${seq().label(b)}`;
    const out = $("#detail-outcome");
    const pause = b.chatType === "consent" || b.chatType === "confirm";
    out.textContent = b.ref.kind === "call" ? statusMeaning(content, b.ref.data) : (b.outcome?.reason ?? "");
    out.className = `chip ${pause ? "pause" : b.outcome ? (b.outcome.ok ? "ok" : "ko") : ""}`;
    $("#detail-time").textContent = b.ref.kind === "call" ? `${b.ref.data.durationMs} ms` : "";
    const panels = { explain: explainTab, request: requestTab, response: responseTab, credentials: credentialsTab, related: (x) => relatedTab(x, rel) };
    for (const t of document.querySelectorAll("#detail [role=tab]")) {
        const on = t.dataset.tab === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
    }
    $("#detail-body").innerHTML = panels[tab](b);
    $("#detail-curl").disabled = b.ref.kind !== "call";
    const list = order();
    const at = list.indexOf(key(current));
    $("#detail-prev").disabled = at <= 0;
    $("#detail-next").disabled = at < 0 || at >= list.length - 1;
}

// Interactions in drawn order: a request and its reply count once.
const key = (i) => {
    const b = beat(i);
    return b?.ref.kind === "call" ? b.ref.data : b;
};
function order() {
    const out = [];
    for (const i of seq().shown()) {
        const b = beat(i);
        if (b.ref.kind === "chat" && b.chatType === "user") continue;
        const k = key(i);
        if (!out.includes(k)) out.push(k);
    }
    return out;
}
function move(delta) {
    const list = order();
    const next = list[list.indexOf(key(current)) + delta];
    if (!next) return;
    current = seq().shown().find((i) => key(i) === next);
    render();
}

function open(index) {
    current = index;
    tab = "explain";
    opener = document.activeElement;
    render();
    if (!dialog.open) dialog.showModal();
    $("#detail-body").scrollTop = 0;
}

function close() {
    if (dialog.open) dialog.close();
}

async function copy(text, btn) {
    try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied";
    } catch {
        btn.textContent = "Copy failed";
    }
    setTimeout(() => (btn.textContent = btn.dataset.label ?? "Copy"), 1400);
}

async function init() {
    content = await (await fetch("explanations.json")).json();
    glossary = await (await fetch("glossary.json")).json().catch(() => undefined);
    roles = hostRoles(await (await fetch("/api/config")).json().catch(() => ({})));
    document.addEventListener("detail:open", (e) => open(e.detail.index));
    dialog.addEventListener("close", () => {
        seq().select(current, relatedIndexes(seq().queue(), current)); // the row stays highlighted
        // After the dialog restores its own focus, give it back to the arrow.
        setTimeout(() => (document.querySelector(`#sq-body .msg[data-beat="${current}"]`) ?? opener)?.focus?.({ preventScroll: true }), 0);
    });
    // A click on the backdrop (outside the box) closes.
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog) close();
        const go = e.target.closest?.("[data-goto]");
        if (go) {
            current = Number(go.dataset.goto);
            tab = "explain";
            render();
        }
        const c = e.target.closest?.("[data-copy]");
        if (c) copy(c.dataset.copy, c);
        const t = e.target.closest?.("[role=tab]");
        if (t) {
            tab = t.dataset.tab;
            render();
            t.focus();
        }
    });
    dialog.addEventListener("keydown", (e) => {
        if (e.target.closest?.("input, select, textarea")) return;
        if (e.target.getAttribute?.("role") === "tab" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            // Inside the tab list the arrows move between tabs.
            const tabs = [...document.querySelectorAll("#detail [role=tab]")];
            const i = tabs.indexOf(e.target) + (e.key === "ArrowRight" ? 1 : -1);
            const t = tabs[(i + tabs.length) % tabs.length];
            tab = t.dataset.tab;
            render();
            t.focus();
            e.preventDefault();
            return;
        }
        if (e.key === "ArrowLeft") move(-1);
        else if (e.key === "ArrowRight") move(1);
    });
    $("#detail-close").addEventListener("click", close);
    $("#detail-prev").addEventListener("click", () => move(-1));
    $("#detail-next").addEventListener("click", () => move(1));
    $("#detail-curl").dataset.label = "Copy as curl";
    $("#detail-curl").addEventListener("click", (e) => {
        const b = beat(current);
        if (b?.ref.kind === "call") copy(curlFor(b.ref.data), e.currentTarget);
    });
}

init();
