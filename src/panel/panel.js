// Control panel: scenarios, live sequence diagram, call inspector, audit and the estimated
// comparison. Plain browser JavaScript; data comes from the agents' control API.
"use strict";

const $ = (s) => document.querySelector(s);
const state = { scenarios: [], items: [], selected: null, audit: [], running: null, last: {}, config: null };

// Field names by origin: Personal Agent Protocol, existing standards, or chosen by Aurora.
const POPPY = new Set(["poppy-session", "poppy-version", "poppy-extensions", "poppy_dlg", "sid", "agent_id", "protocol_version", "organization", "scope_hints", "changes", "personal_data", "apis", "agent", "protocols", "web", "browser_session_endpoint", "tasks", "excluded_tasks", "alternative", "instructions", "references", "feedback", "conversation_id", "events", "cursor", "has_more", "working", "handoff", "responder", "closed", "author", "role", "as_of_request", "as_of_cursor", "context", "user_available", "parent_conversation_id", "user_requested_event_id", "protected_resources", "task", "description"]);
const STD = new Set(["authorization", "www-authenticate", "access_token", "refresh_token", "token_type", "expires_in", "scope", "scopes_supported", "iss", "aud", "iat", "exp", "jti", "sub", "htm", "htu", "ath", "kid", "alg", "typ", "client_id", "client_assertion", "client_assertion_type", "code", "state", "redirect_uri", "request_uri", "resource", "authorization_servers", "issuer", "jsonrpc", "method", "params", "result", "id", "content-type", "cache-control", "retry-after", "location", "set-cookie", "idempotency-key", "openapi", "servers", "paths", "error", "error_description", "grant_type", "token_endpoint", "revocation_endpoint", "authorization_endpoint", "grant_types_supported", "structuredContent", "content", "protocolVersion", "capabilities", "clientInfo", "serverInfo", "type", "text"]);
const origin = (k) => (POPPY.has(k.toLowerCase()) ? "o-poppy" : STD.has(k.toLowerCase()) ? "o-std" : "o-company");

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function renderJson(v, indent = 0) {
    const pad = "  ".repeat(indent);
    if (Array.isArray(v)) {
        if (!v.length) return "[]";
        return `[\n${v.map((x) => pad + "  " + renderJson(x, indent + 1)).join(",\n")}\n${pad}]`;
    }
    if (v && typeof v === "object") {
        const keys = Object.keys(v);
        if (!keys.length) return "{}";
        return `{\n${keys.map((k) => `${pad}  <span class="${origin(k)}">"${esc(k)}"</span>: ${renderJson(v[k], indent + 1)}`).join(",\n")}\n${pad}}`;
    }
    return esc(JSON.stringify(v));
}
const block = (v) => `<pre class="json">${typeof v === "string" ? esc(v) : renderJson(v)}</pre>`;
const statusClass = (s) => (s === "error" || s >= 500 ? "s5" : s >= 400 ? "s4" : "s2");

// ---- scenarios -----------------------------------------------------------------------------

async function loadScenarios() {
    state.scenarios = await (await fetch("/api/scenarios")).json();
    renderScenarios();
}

function renderScenarios() {
    $("#scenarios").innerHTML = state.scenarios
        .map((s) => {
            const st = state.running === s.id ? "running" : s.last ?? "todo";
            const label = { todo: "da fare", running: "in corso", ok: "ok", failed: "fallito" }[st];
            return `<li class="${state.running === s.id ? "active" : ""}"><span class="t">${s.id} · ${esc(s.title)}<span class="prio">${s.priority}</span></span>
<span class="chip ${st}">${label}</span><span class="s">${esc(s.summary)}</span>
<span><button class="run" data-run="${s.id}" ${state.running ? "disabled" : ""}>Esegui</button></span></li>`;
        })
        .join("");
}

async function run(id) {
    state.running = id;
    state.chat = false;
    state.items = [];
    state.selected = null;
    $("#steps").innerHTML = "";
    $("#running").textContent = `· ${id} in corso…`;
    renderScenarios();
    renderDiagram();
    try {
        const res = await (await fetch(`/api/scenarios/${id}/run`, { method: "POST" })).json();
        state.last[id] = res;
        const sc = state.scenarios.find((s) => s.id === id);
        if (sc) sc.last = res.status;
        // The runner's result is authoritative for the PA's calls; keep the live audit items.
        state.items = [...res.calls.map(callItem), ...state.items.filter((i) => i.kind === "audit")].sort((a, b) => a.t - b.t || a.seq - b.seq);
        $("#steps").innerHTML = res.steps.map((s) => `<div class="step ${s.ok ? "ok" : "ko"}"><b>${s.ok ? "✓" : "✗"} ${esc(s.title)}</b>${esc(s.detail)}</div>`).join("");
        const sid = firstSid(res);
        if (sid) $("#sid").value = sid;
        await loadAudit();
        if (id === "S5") renderComparison();
    } finally {
        state.running = null;
        $("#running").textContent = "";
        renderScenarios();
        renderDiagram();
    }
}

function firstSid(res) {
    const c = res.calls.find((x) => x.credentials?.sessionJwt?.claims?.sid);
    return c?.credentials.sessionJwt.claims.sid;
}

// ---- diagram -------------------------------------------------------------------------------

const LANES = ["Utente", "Personal Agent", "Gateway", "Login", "Servizi interni", "Altri domini"];
// Same vocabulary as the Theater: Persona, Agente AI, Sistema.
const LANE_KINDS = [["person", "Persona"], ["agent", "Agente AI di Marta"], ["system", "Sistema"], ["system", "Sistema"], ["system", "Sistema"], ["system", "Sistema"]];
const crossesBorder = (a, b) => [0, 1, 5].includes(a) !== [0, 1, 5].includes(b); // Poppy protocol
function laneOf(name) {
    if (/Browser di Marta/.test(name)) return 0;
    if (/Demo Agent|Agente B/.test(name)) return 1;
    if (/^gateway-|^Gateway/.test(name)) return 2;
    if (/login/i.test(name)) return 3;
    if (/Imitatore/.test(name)) return 5;
    return 4;
}

function callItem(c) {
    const path = new URL(c.url).pathname;
    return { kind: "call", t: Date.parse(c.at), seq: c.seq, from: laneOf(c.actor), to: laneOf(c.target), label: `${c.method} ${path}`, status: c.status, actor: c.actor, target: c.target, data: c };
}
function auditItem(e) {
    return { kind: "audit", t: Date.parse(e.at), seq: 0, from: laneOf(e.component), to: laneOf(e.target), label: `${e.target}: ${e.action}`, status: e.outcome === "ok" ? 200 : e.outcome === "denied" ? 403 : 500, data: e };
}

function renderDiagram() {
    const items = state.items.slice(-140);
    if (!items.length) {
        $("#diagram").innerHTML = '<p class="muted">Esegui uno scenario: le chiamate compaiono qui in tempo reale.</p>';
        return;
    }
    const W = Math.max(640, $("#diagram").clientWidth || 640);
    const lx = (i) => 50 + i * ((W - 100) / (LANES.length - 1));
    const H = 52 + items.length * 24 + 10;
    let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Diagramma di sequenza">`;
    svg += '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#667085"/></marker></defs>';
    LANES.forEach((l, i) => {
        svg += `<text class="lane-label" x="${lx(i)}" y="14" text-anchor="middle">${l}</text><text class="lane-kind lk-${LANE_KINDS[i][0]}" x="${lx(i)}" y="27" text-anchor="middle">${LANE_KINDS[i][1]}</text><line class="lane" x1="${lx(i)}" y1="32" x2="${lx(i)}" y2="${H}"/>`;
    });
    items.forEach((it, n) => {
        const y = 52 + n * 24;
        const x1 = lx(it.from), x2 = lx(it.to);
        const cls = it.kind === "audit" ? `int ${statusClass(it.status)}` : `${statusClass(it.status)}${crossesBorder(it.from, it.to) ? " poppy" : ""}`;
        const sel = state.selected === it ? " sel" : "";
        const tx = Math.min(x1, x2) + Math.abs(x2 - x1) / 2;
        const text = `${it.label}${it.kind === "call" ? ` → ${it.status}` : ""}`;
        svg += `<g class="arrow${sel}" data-i="${state.items.indexOf(it)}"><line class="${cls}" x1="${x1}" y1="${y}" x2="${x1 === x2 ? x2 + 30 : x2}" y2="${y}" stroke-width="1.6" marker-end="url(#ah)"/>`;
        svg += `<text x="${tx}" y="${y - 4}" text-anchor="middle">${esc(text.length > 70 ? text.slice(0, 68) + "…" : text)}</text><rect x="${Math.min(x1, x2)}" y="${y - 14}" width="${Math.max(Math.abs(x2 - x1), 30)}" height="20" fill="transparent"/></g>`;
    });
    svg += "</svg>";
    const box = $("#diagram");
    const atBottom = box.parentElement.scrollTop + box.parentElement.clientHeight >= box.parentElement.scrollHeight - 30;
    box.innerHTML = svg;
    if (atBottom) box.parentElement.scrollTop = box.parentElement.scrollHeight;
}

// ---- inspector -----------------------------------------------------------------------------

function enables(c) {
    const www = c.responseHeaders?.["www-authenticate"] ?? "";
    const scope = www.match(/scope="([^"]+)"/)?.[1];
    const err = c.responseBody?.error;
    if (c.status === 401 && /invalid_token/.test(www)) return "Il token non vale più (scaduto o revocato): il PA deve rinnovarlo o continuare senza accesso.";
    if (c.status === 401 && scope) return `Serve l'accesso all'account di Marta con: ${scope}. Il negozio dice esattamente cosa manca.`;
    if (c.status === 403 && scope) return `Il consenso non basta: servono ${scope}. Marta deve approvare di nuovo, il PA non può darselo da solo.`;
    if (err === "invalid_session") return "Session header rifiutato: firma, delega, destinatario, metodo, URL o orario non tornano, oppure il PA è bloccato.";
    if (err === "invalid_client") return "Il server di login rifiuta questo Personal Agent.";
    if (c.credentials?.clientAssertion) return "Il PA si autentica al server di login con una firma (private_key_jwt): nessun segreto condiviso.";
    if (c.credentials?.accessToken) return "Richiesta con accesso all'account, limitata agli scope approvati da Marta.";
    if (c.credentials?.sessionJwt) return "Session anonima: il negozio sa quale PA e quale utente pseudonimo, ma non ha accesso all'account.";
    if (/poppy\.json|oauth-protected-resource|oauth-authorization-server|openapi\.json|agent\.json/.test(c.url)) return "Documento pubblico di discovery: nessuna credenziale.";
    if (c.actor === "Browser di Marta") return "Marta, nel suo browser, sulle pagine del negozio: la password non passa mai dal PA.";
    if (c.actor === "Browser del Demo Agent") return "Il browser del PA usa solo il cookie del negozio, mai il token.";
    return "";
}

// "Demo Agent [Agente AI di Marta]": who is who, as in the Theater.
function who(label) {
    const a = window.theater?.actorOfLabel(label);
    return `<b>${esc(label)}</b>${a ? `<span class="kind-chip k-${a.kind}">${esc(a.tag)}</span>` : ""}`;
}

function renderInspector() {
    const it = state.selected;
    if (!it) return;
    if (it.kind === "audit") {
        const e = it.data;
        const ctx = Object.fromEntries(Object.entries({ sid: e.sid, client_id: e.clientId, user_id: e.userId, account: e.accountId, scopes: e.scopes, request_id: e.requestId }).filter(([, v]) => v !== undefined));
        $("#inspector").innerHTML = `<p>${who(e.component)}${e.target ? ` → ${who(e.target)}` : ""}</p><p class="url">${esc(e.action)}</p>
<h3>Contesto propagato</h3>${block(ctx)}
<h3>Esito</h3><p class="${e.outcome}">${esc(e.outcome)} ${esc(e.detail ?? "")}</p>
<p class="muted">Il gateway passa ai servizi un contesto firmato a vita breve; il Session JWT e il token restano al gateway.</p>`;
        return;
    }
    const c = it.data;
    const cred = c.credentials ?? {};
    let credHtml = "";
    if (cred.sessionJwt) credHtml += `<p><span class="o-poppy">Poppy-Session</span>: JWT firmato per questa sola richiesta (mostrato decodificato, senza firma)</p>${block(cred.sessionJwt)}`;
    if (cred.accessToken) credHtml += `<p><span class="o-std">Authorization</span>: Bearer access token (presente, mai mostrato)</p>`;
    if (cred.clientAssertion) credHtml += `<p><span class="o-std">client_assertion</span>: firmata con la chiave del PA (presente, mai mostrata)</p>`;
    if (!credHtml) credHtml = "<p class='muted'>Nessuna credenziale di protocollo.</p>";
    const what = enables(c);
    $("#inspector").innerHTML = `<p>${who(c.actor)} → ${who(c.target)} <span class="status ${statusClass(c.status)}">${esc(c.status)}</span> <span class="muted">${c.durationMs} ms</span></p>
<p class="url">${esc(c.method)} ${esc(c.url)}</p>${what ? `<div class="enables">${esc(what)}</div>` : ""}
<h3>Credenziale usata</h3>${credHtml}
${c.requestBody !== undefined ? `<h3>Richiesta</h3>${block(c.requestBody)}` : ""}
<h3>Risposta</h3>${c.responseHeaders && Object.keys(c.responseHeaders).length ? block(c.responseHeaders) : ""}${c.responseBody !== undefined ? block(c.responseBody) : c.error ? `<p>${esc(c.error)}</p>` : ""}`;
}

// ---- audit ---------------------------------------------------------------------------------

async function loadAudit() {
    const q = new URLSearchParams();
    if ($("#sid").value.trim()) q.set("sid", $("#sid").value.trim());
    if ($("#component").value) q.set("component", $("#component").value);
    const body = await (await fetch(`/api/audit?${q}`)).json();
    state.audit = body.events ?? [];
    renderAudit();
}

function renderAudit() {
    const comps = [...new Set(state.audit.map((e) => e.component))].sort();
    const sel = $("#component");
    const cur = sel.value;
    for (const c of comps) if (![...sel.options].some((o) => o.value === c)) sel.add(new Option(c, c));
    sel.value = cur;
    $("#audit tbody").innerHTML = state.audit
        .slice(-400)
        .reverse()
        .map(
            (e) => `<tr><td>${esc(new Date(e.at).toLocaleTimeString("it-IT"))}</td><td>${esc(e.component)}</td><td>${esc(e.action)}</td><td class="${e.outcome}">${esc(e.outcome)}</td>
<td>${e.sid ? `<span class="sid" data-sid="${esc(e.sid)}">${esc(e.sid.slice(0, 10))}…</span>` : ""}</td><td>${esc((e.clientId ?? "").replace(/^https:\/\//, "").replace(/\/agent\.json$/, ""))}</td>
<td>${esc((e.scopes ?? []).join(" "))}</td><td>${esc(e.detail ?? "")}</td></tr>`,
        )
        .join("");
}

// ---- comparison (estimate) -----------------------------------------------------------------

async function renderComparison() {
    const box = $("#comparison");
    if (!$("#compare").checked) return void (box.hidden = true);
    box.hidden = false;
    const r = state.last.S5;
    if (!r) {
        box.innerHTML = '<p class="muted">Esegui S5 per misurare il reso.</p>';
        return;
    }
    const sid = firstSid(r);
    const events = sid ? ((await (await fetch(`/api/audit?sid=${encodeURIComponent(sid)}`)).json()).events ?? []) : [];
    const internal = events.filter((e) => e.component.startsWith("gateway") && e.target && e.target !== "contact-center");
    const services = [...new Set(internal.map((e) => e.target))];
    const returnCalls = r.calls.filter((c) => c.method === "POST" && /\/returns$/.test(new URL(c.url).pathname) && c.actor === "Demo Agent");
    const passwordSeen = r.calls.filter((c) => c.actor !== "Browser di Marta" && JSON.stringify(c.requestBody ?? "").includes('"password"')).length;
    // Granted scopes, from the token response (or the request, when the response leaves scope out: 4.7).
    const tokenCall = r.calls.find((c) => c.responseBody && typeof c.responseBody.scope === "string");
    const parCall = r.calls.find((c) => c.requestBody && typeof c.requestBody.scope === "string");
    const granted = (tokenCall?.responseBody.scope ?? parCall?.requestBody.scope ?? "").split(" ").filter(Boolean).length;
    const totalScopes = state.config?.scopes.length ?? 5;
    const agents = 2;
    box.innerHTML = `<h2>Confronto "senza Poppy"</h2>
<p class="estimate"><b>Stima.</b> Ricavata solo dai numeri misurati in questa esecuzione di S5 (non è un dato di mercato): un'integrazione su misura in cui l'agente chiama direttamente ogni servizio con la sessione di Marta.</p>
<table><thead><tr><th></th><th>Con Poppy (misurato)</th><th>Senza Poppy (stima)</th></tr></thead><tbody>
<tr><td>Richieste dell'agente per il reso</td><td>1${returnCalls.length > 1 ? ` (lo scenario ne invia altre ${returnCalls.length - 1} apposta, per provare l'idempotenza)` : ""}</td><td>${internal.filter((e) => e.action !== "GET /orders").length} (una per chiamata interna misurata)</td></tr>
<tr><td>Servizi che l'agente deve conoscere</td><td>1 (il gateway)</td><td>${services.length} (${esc(services.join(", "))})</td></tr>
<tr><td>Password di Marta vista dall'agente</td><td>${passwordSeen} volte</td><td>sì: serve la sua sessione completa</td></tr>
<tr><td>Granularità del consenso</td><td>${granted} scope su ${totalScopes}, scelti da Marta</td><td>tutto o niente</td></tr>
<tr><td>Integrazioni da costruire per ${agents} agenti</td><td>0 su misura (protocollo comune)</td><td>${agents * services.length} (agenti × servizi)</td></tr>
<tr><td>Revoca di un solo agente</td><td>sì, senza toccare gli altri (vedi S8)</td><td>solo cambiando la password</td></tr>
</tbody></table>`;
}

// ---- live stream ---------------------------------------------------------------------------

function connect() {
    const es = new EventSource("/api/stream");
    es.onmessage = (m) => {
        const item = JSON.parse(m.data);
        document.dispatchEvent(new CustomEvent("panel:stream", { detail: item }));
        if (item.kind === "scenario" && item.id === "CHAT" && item.status === "running") {
            // A chat started: the diagram follows its calls like a scenario run.
            state.chat = true;
            state.items = [];
            renderDiagram();
        }
        if (item.kind === "call" && (state.running || (state.chat && item.scenario === "CHAT"))) {
            state.items.push(callItem(item.call));
            renderDiagram();
        } else if (item.kind === "audit") {
            const e = item.event;
            if ((state.running || state.chat) && e.component.startsWith("gateway") && e.target) {
                state.items.push(auditItem(e));
                renderDiagram();
            }
        } else if (item.kind === "scenario" && item.status === "reset") {
            for (const s of state.scenarios) s.last = undefined;
            renderScenarios();
        }
    };
}

// Other views (the theater) open the same inspector.
window.panel = {
    inspect(kind, data) {
        state.selected = kind === "call" ? callItem(data) : auditItem(data);
        renderInspector();
    },
};

// ---- events --------------------------------------------------------------------------------

document.addEventListener("click", async (ev) => {
    const t = ev.target;
    const runBtn = t.closest?.("[data-run]");
    if (runBtn) return run(runBtn.dataset.run);
    const arrow = t.closest?.(".arrow");
    if (arrow) {
        state.selected = state.items[Number(arrow.dataset.i)];
        renderDiagram();
        renderInspector();
        return;
    }
    if (t.dataset?.sid) {
        $("#sid").value = t.dataset.sid;
        loadAudit();
    }
});
$("#reset").addEventListener("click", async () => {
    $("#reset").disabled = true;
    await fetch("/api/reset", { method: "POST" });
    state.items = [];
    state.last = {};
    $("#steps").innerHTML = "";
    $("#inspector").innerHTML = '<p class="muted">Ambiente ripristinato.</p>';
    renderDiagram();
    await loadAudit();
    $("#reset").disabled = false;
});
$("#compare").addEventListener("change", renderComparison);
$("#sid").addEventListener("change", loadAudit);
$("#component").addEventListener("change", loadAudit);
$("#clear-filter").addEventListener("click", () => {
    $("#sid").value = "";
    $("#component").value = "";
    loadAudit();
});
window.addEventListener("resize", renderDiagram);
$("#tech").addEventListener("toggle", renderDiagram);

(async () => {
    state.config = await (await fetch("/api/config")).json();
    await loadScenarios();
    await loadAudit();
    connect();
})();
