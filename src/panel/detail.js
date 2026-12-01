// Detail of one interaction, in a modal over the diagram: explanation, request, response,
// credentials and the calls tied to it. Everything comes from what was already recorded (and
// redacted before it left the server); nothing is sent again. Esc, the ✕ or a click outside
// closes it; ← and → move to the previous or next interaction.
import { curlFor, explain, hiddenValue, originOf, relatedIndexes, statusMeaning } from "./detail-core.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dialog = $("#detail");
let content;
let current = null; // beat index
let tab = "explain";
let opener = null;

const seq = () => window.sequence;
const beat = (i) => seq().queue()[i];

// ---- formatting ------------------------------------------------------------------------------

const ORIGIN_LABEL = { poppy: "Poppy", std: "standard (OAuth, HTTP)", mcp: "standard esistente: MCP", company: "scelto da Aurora" };
const originLegend = () => `<p class="origins">Origine dei campi: ${Object.entries(ORIGIN_LABEL).map(([k, v]) => `<span class="o-${k}">${esc(v)}</span>`).join(" · ")}</p>`;
const secretChip = (h) => `<span class="secret" title="Valore mai mostrato">oscurato · ${esc(h.kind)} · ${h.length} caratteri</span>`;

function value(v) {
    const h = hiddenValue(v);
    if (h) return secretChip(h);
    if (typeof v === "string" && /…\[firma oscurata\]$/.test(v)) return `<span class="str">"${esc(v.replace(/…\[firma oscurata\]$/, ""))}…"</span> <span class="secret">firma oscurata</span>`;
    if (typeof v === "string") return `<span class="str">${esc(JSON.stringify(v))}</span>`;
    if (typeof v === "number") return `<span class="num">${v}</span>`;
    if (typeof v === "boolean" || v === null) return `<span class="lit">${String(v)}</span>`;
    return esc(String(v));
}

// A header value as sent: plain text, secrets as chips.
function plain(v) {
    if (hiddenValue(v) || /…\[firma oscurata\]$/.test(v)) return value(v);
    return esc(String(v)).replace(/\[oscurato · ([^·\]]+) · (\d+) caratteri\]/g, (_m, kind, n) => secretChip({ kind, length: Number(n) }));
}

// JSON with indentation, keys coloured by origin, secrets as grey chips.
function json(v, indent = 0) {
    const pad = "  ".repeat(indent);
    if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${pad}  ${json(x, indent + 1)}`).join(",\n")}\n${pad}]` : "[]";
    if (v && typeof v === "object") {
        const keys = Object.keys(v);
        return keys.length ? `{\n${keys.map((k) => `${pad}  <span class="key o-${originOf(k)}">"${esc(k)}"</span>: ${json(v[k], indent + 1)}`).join(",\n")}\n${pad}}` : "{}";
    }
    return value(v);
}

function code(v, raw) {
    const text = typeof v === "string" ? esc(v) : json(v);
    return `<div class="code"><button type="button" class="copy" data-copy="${esc(raw ?? (typeof v === "string" ? v : JSON.stringify(v, null, 2)))}">Copia</button><pre>${text}</pre></div>`;
}

function headers(h) {
    const rows = Object.entries(h ?? {});
    if (!rows.length) return `<p class="muted">Nessun header registrato.</p>`;
    return `<table class="kv"><tbody>${rows
        .map(([k, v]) => `<tr><th class="o-${originOf(k)}" scope="row">${esc(k)}</th><td><code>${plain(v)}</code>${content.headers[k] ? `<div class="why">${esc(content.headers[k])}</div>` : ""}</td></tr>`)
        .join("")}</tbody></table>`;
}

function claims(title, jwt, own = {}) {
    const row = (k, v) => `<tr><th class="o-${originOf(k)}" scope="row">${esc(k)}</th><td><code>${value(typeof v === "object" && v !== null ? JSON.stringify(v) : v)}</code>${k === "iat" || k === "exp" || k === "nbf" ? ` <span class="muted">${esc(new Date(Number(v) * 1000).toLocaleTimeString("it-IT"))}</span>` : ""}</td><td class="why">${esc(own[k] ?? content.claims[k] ?? "")}</td></tr>`;
    return `<h3>${esc(title)}</h3><p><code>${value(jwt.compact)}</code></p>
<table class="claims"><thead><tr><th>Campo</th><th>Valore</th><th>Cosa significa</th></tr></thead><tbody>
<tr class="sub"><td colspan="3">Header</td></tr>${Object.entries(jwt.header).map(([k, v]) => row(k, v)).join("")}
<tr class="sub"><td colspan="3">Claim</td></tr>${Object.entries(jwt.claims).map(([k, v]) => row(k, v)).join("")}</tbody></table>`;
}

// ---- tabs ------------------------------------------------------------------------------------

function explainTab(b) {
    if (b.ref.kind === "chat") {
        const kinds = { user: "Marta scrive al suo agente.", reply: "L'agente risponde a Marta.", consent: "L'agente chiede a Marta un permesso: lei decide sulla pagina del negozio.", confirm: "Prima di un'azione irreversibile l'agente chiede conferma, con un testo scritto dal codice.", error: "Il turno si è fermato per un errore del motore.", stopped: "L'agente si è fermato: ha raggiunto un limite di sicurezza." };
        return `<p class="lead">${esc(kinds[b.chatType] ?? "Messaggio in chat.")}</p><blockquote>${esc(b.ref.data.text || b.text)}</blockquote><p class="muted">La chat tra Marta e il suo agente è privata: non passa dal negozio.</p>`;
    }
    const e = explain(content, b.ref);
    if (!e) return `<p>${esc(b.text)}</p>`;
    return `<p class="lead">${esc(e.title)}</p>
<dl class="explain"><dt>Cosa succede</dt><dd>${esc(e.what)}</dd>${e.why ? `<dt>Perché</dt><dd>${esc(e.why)}</dd>` : ""}${e.enables ? `<dt>Cosa permette</dt><dd>${esc(e.enables)}</dd>` : ""}</dl>
<p class="refs">${e.refs.map((r) => `<a href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">${esc(r.label)} ↗</a>`).join("")}</p>
<p class="say"><span class="muted">Nel diagramma:</span> ${esc(b.text)}</p>${flaggedNote(b)}`;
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
        return `${originLegend()}<p class="url"><b>${esc(e.component)}</b> → <b>${esc(e.target ?? e.component)}</b> · ${esc(e.action)}</p><h3>Contesto firmato passato al servizio</h3>${code(ctx)}<p class="muted">Il servizio interno non riceve né l'header di sessione né il token: solo questo contesto, firmato dal gateway e valido pochi secondi.</p>`;
    }
    if (b.ref.kind !== "call") return `<p class="muted">Messaggio di chat: nessuna richiesta HTTP.</p>`;
    const c = b.ref.data;
    return `${originLegend()}<p class="url"><span class="method">${esc(c.method)}</span> ${esc(c.url)}</p><h3>Header</h3>${headers(c.requestHeaders)}${c.requestBody !== undefined ? `<h3>Body</h3>${code(c.requestBody)}` : ""}`;
}

function responseTab(b) {
    if (b.ref.kind === "audit") return `<p class="lead">${esc(b.ref.data.outcome)}</p><p>${esc(b.ref.data.detail ?? "")}</p>`;
    if (b.ref.kind !== "call") return `<p class="muted">Messaggio di chat: nessuna risposta HTTP.</p>`;
    const c = b.ref.data;
    return `${originLegend()}<p class="lead status ${c.status === "error" || c.status >= 400 ? "ko" : "ok"}">${esc(statusMeaning(content, c))}</p>${c.error ? `<p>${esc(c.error)}</p>` : ""}<h3>Header</h3>${headers(c.responseHeaders)}${c.responseBody !== undefined ? `<h3>Body</h3>${code(c.responseBody)}` : ""}`;
}

function credentialsTab(b) {
    if (b.ref.kind === "audit") return `<p>Dentro Aurora il gateway firma un contesto per il servizio; non è mostrato perché è una credenziale, anche se dura pochi secondi.</p>`;
    if (b.ref.kind !== "call") return `<p class="muted">Nessuna credenziale: è la chat privata tra Marta e il suo agente.</p>`;
    const cr = b.ref.data.credentials ?? {};
    const parts = [];
    if (cr.sessionJwt) parts.push(claims("Header di sessione (Poppy-Session)", cr.sessionJwt));
    if (cr.delegation) parts.push(claims("Delega (poppy_dlg)", cr.delegation));
    if (cr.clientAssertion) parts.push(claims("Firma dell'agente verso il login (client_assertion)", cr.clientAssertion, content.assertionClaims));
    const secrets = [cr.accessToken && { kind: "access token", length: cr.accessToken.length }, cr.cookie && { kind: "cookie", length: cr.cookie.length }].filter(Boolean);
    for (const k of ["code", "code_verifier", "password", "refresh_token", "access_token"]) {
        for (const src of [b.ref.data.requestBody, b.ref.data.responseBody]) {
            const h = src && typeof src === "object" ? hiddenValue(src[k]) : null;
            if (h) secrets.push(h);
        }
    }
    if (secrets.length) parts.push(`<h3>Segreti</h3><p>${secrets.map(secretChip).join(" ")}</p><p class="muted">Di token, codici, verifier e password il pannello conosce solo il tipo e la lunghezza.</p>`);
    return parts.length ? parts.join("") : `<p class="muted">Nessuna credenziale: documento pubblico.</p>`;
}

function relatedTab(b, rel) {
    const others = rel.filter((i) => i !== current);
    const c = b.ref.kind === "call" ? b.ref.data : null;
    const sid = c?.credentials?.sessionJwt?.claims?.sid ?? (b.ref.kind === "audit" ? b.ref.data.sid : undefined);
    const jti = c?.credentials?.sessionJwt?.claims?.jti ?? (b.ref.kind === "audit" ? b.ref.data.requestId : undefined);
    const facts = `<dl class="facts">${c ? `<dt>Durata</dt><dd>${c.durationMs} ms</dd>` : ""}${sid ? `<dt>Session (pseudonima)</dt><dd><code>${esc(sid)}</code></dd>` : ""}${jti ? `<dt>Id della richiesta</dt><dd><code>${esc(jti)}</code></dd>` : ""}<dt>Ora</dt><dd>${esc(new Date(b.t).toLocaleTimeString("it-IT"))}</dd></dl>`;
    if (!others.length) return `${facts}<p class="muted">Nessuna chiamata collegata.</p>`;
    return `${facts}<h3>Chiamate collegate</h3><p class="muted">Evidenziate anche nel diagramma.</p><ol class="related">${others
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
        btn.textContent = "Copiato";
    } catch {
        btn.textContent = "Copia non riuscita";
    }
    setTimeout(() => (btn.textContent = btn.dataset.label ?? "Copia"), 1400);
}

async function init() {
    content = await (await fetch("explanations.json")).json();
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
    $("#detail-curl").dataset.label = "Copia come curl";
    $("#detail-curl").addEventListener("click", (e) => {
        const b = beat(current);
        if (b?.ref.kind === "call") copy(curlFor(b.ref.data), e.currentTarget);
    });
}

init();
