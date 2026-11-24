// Chat with Marta's assistant. Text from the assistant and the Company is always shown as text,
// never as HTML. Consent and confirmation cards are answered here by Marta, not by the assistant.
// The chat is a second view of the Theater's timeline: each protocol step appears as a small line
// when its beat starts on stage, and the answer (or card) when the turn's final beat starts, so
// pause, step and speed apply to both. "Istantaneo" shows the text without waiting.
import { iconSvg } from "./cast-icons.js";
import { createChatPacer, turnSteps } from "./theater-core.js";

const $ = (s) => document.querySelector(s);
const state = { info: null, busy: false, scopeLabels: {}, scopeHints: {}, steps: null, shownSteps: new Map(), turns: new Map() };
const pacer = createChatPacer();
const FALLBACK_MS = 5000; // the stream lost the turn's final line: show the answer anyway

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}

async function api(path, body) {
    const res = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
    return json;
}

const label = (s) => state.scopeLabels[s] ?? s;

function scrollLog() {
    const log = $("#chat-log");
    log.scrollTop = log.scrollHeight;
}

// Same icon, colour and label as in the Theater: Persona, Agente AI (whose), Sistema.
function avatar(id) {
    const a = window.theater?.actor(id);
    const span = el("span", `av k-${a?.kind ?? "system"}`);
    span.innerHTML = iconSvg(a?.icon ?? "person", 14); // static icon markup, no data
    span.append(` ${a?.name ?? id} `, el("span", "tag", a?.tag ?? ""));
    return span;
}

function bubble(who, text, extra) {
    const li = el("li", `msg ${who}`);
    const head = el("span", "who");
    if (who === "user") head.append(avatar("marta"));
    else if (who === "agent") head.append(avatar(window.theater?.actorOfLabel(state.agentName)?.id ?? "demo"));
    else head.textContent = "Pannello";
    li.append(head, el("p", "", text));
    if (extra) li.append(extra);
    $("#chat-log").append(li);
    scrollLog();
    return li;
}

// "What happened" under a reply: counts from the calls of this turn; click opens the inspector.
function whatHappened(r) {
    const s = r.summary;
    const parts = [`${s.calls} ${s.calls === 1 ? "chiamata" : "chiamate"}`];
    if (s.signIn) parts.push("login sulla pagina di Aurora");
    if (s.scopes.length) parts.push(`permesso: ${s.scopes.map(label).join(", ")}`);
    if (s.refusals) parts.push(`${s.refusals} ${s.refusals === 1 ? "rifiuto" : "rifiuti"} del negozio`);
    if (r.brain === "anthropic" && r.usage.inputTokens) parts.push(`${r.usage.inputTokens}+${r.usage.outputTokens} token`);
    const b = el("button", "happened", `${parts.join(" · ")} ›`);
    b.type = "button";
    b.title = "Apri l'ultima chiamata nell'ispettore e guarda il Teatro";
    b.disabled = !r.calls.length;
    b.addEventListener("click", () => {
        const last = r.calls[r.calls.length - 1];
        if (last) window.panel?.inspect("call", last);
        $("#center").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return b;
}

function consentCard(p) {
    const card = el("div", "card consent");
    card.append(el("h3", "", "Il negozio chiede il permesso di Marta"), el("p", "", `${p.reason} L'assistente chiede:`));
    const list = el("div", "scopes");
    for (const s of p.scopes) {
        const l = el("label");
        const cb = el("input");
        cb.type = "checkbox";
        cb.checked = true;
        cb.value = s;
        l.append(cb, ` ${label(s)}`);
        if (state.scopeHints[s] === "irreversible") l.append(el("span", "warn", " · include azioni che non si possono annullare"));
        list.append(l);
    }
    card.append(list, el("p", "muted", "Marta accede sulla pagina di Aurora e sceglie lei: la password non passa mai dall'assistente."));
    const ok = el("button", "run", "Accedi e approva");
    const no = el("button", "", "Non ora");
    ok.type = no.type = "button";
    ok.addEventListener("click", () => resolve(card, p.id, true, [...list.querySelectorAll("input:checked")].map((i) => i.value)));
    no.addEventListener("click", () => resolve(card, p.id, false));
    const row = el("div", "row");
    row.append(ok, no);
    card.append(row);
    return card;
}

function confirmCard(p) {
    const card = el("div", "card confirm");
    card.append(el("h3", "", "Conferma di Marta"), el("p", "", p.summary), el("p", "muted", "Testo preparato dal sistema con i dati dell'ordine, non dall'assistente."));
    const ok = el("button", "run", "Sì, procedi");
    const no = el("button", "", "No");
    ok.type = no.type = "button";
    ok.addEventListener("click", () => resolve(card, p.id, true));
    no.addEventListener("click", () => resolve(card, p.id, false));
    const row = el("div", "row");
    row.append(ok, no);
    card.append(row);
    return card;
}

function show(r) {
    const after = r.calls?.length || r.steps?.length ? whatHappened(r) : undefined;
    if (r.reply) bubble("agent", r.reply, after);
    if (r.stopped) bubble("system", `Agente fermato: ${r.stopped.message}`, after);
    if (r.error) {
        const li = bubble("system", r.error, after);
        if (state.info?.settings.brain === "anthropic") {
            const b = el("button", "", "Passa alla modalità a regole");
            b.type = "button";
            b.addEventListener("click", () => restart({ brain: "rules" }));
            li.append(b);
        }
    }
    if (r.pause) {
        const li = bubble("agent", r.pause.kind === "consent" ? "Per continuare serve il tuo permesso." : "Prima di procedere ti chiedo conferma.", after);
        li.append(r.pause.kind === "consent" ? consentCard(r.pause) : confirmCard(r.pause));
        li.querySelector(".card button")?.focus();
    }
}

// ---- steps, in the Theater's rhythm ------------------------------------------------------

// A turn's steps go in a list right after the line that started it (Marta's message or answer).
function openSteps() {
    const li = el("li", "turn-steps");
    const ol = el("ol", "steps");
    ol.setAttribute("aria-label", "Cosa succede, passo per passo");
    li.append(ol);
    $("#chat-log").append(li);
    state.steps = ol;
}

function markCurrent(index) {
    document.querySelectorAll("#chat-log .step.current").forEach((n) => n.classList.remove("current"));
    state.shownSteps.get(index)?.classList.add("current");
}

function addStep(beat, index) {
    if (state.shownSteps.has(index)) return markCurrent(index); // replayed by Riavvolgi
    if (!state.steps) openSteps();
    const li = el("li", `step ${beat.outcome ? (beat.outcome.ok ? "ok" : "ko") : ""}`);
    li.dataset.index = String(index);
    li.tabIndex = 0;
    li.classList.add(`ch-${beat.channel ?? "none"}`);
    const head = el("span", "who");
    head.append(avatar(beat.from));
    if (beat.from !== beat.to) head.append(el("span", "arrow", "→"), avatar(beat.to));
    else head.append(` ${(window.theater?.label(beat) ?? "").split(" ").pop()}`);
    li.append(head, document.createTextNode(": "), el("span", "", beat.text));
    if (beat.badge) li.append(el("span", `badge ch-${beat.channel ?? "none"}`, beat.badge));
    li.title = `${window.theater?.channels?.[beat.channel] ?? ""} · passa sopra per vederlo nel Teatro, doppio clic per l'ispettore`;
    if (beat.outcome) li.append(el("span", `res ${beat.outcome.ok ? "ok" : "ko"}`, beat.outcome.ok ? `✓ ${beat.outcome.reason || "ok"}` : `✕ ${beat.outcome.reason}`));
    const focus = (on) => document.dispatchEvent(new CustomEvent("chat:focus", { detail: { index: on ? index : null } }));
    li.addEventListener("mouseenter", () => focus(true));
    li.addEventListener("focus", () => focus(true));
    li.addEventListener("mouseleave", () => focus(false));
    li.addEventListener("click", () => focus(true));
    li.addEventListener("dblclick", () => {
        const ref = beat.ref;
        if (ref && (ref.kind === "call" || ref.kind === "audit")) window.panel?.inspect(ref.kind, ref.data);
    });
    state.steps.append(li);
    state.shownSteps.set(index, li);
    markCurrent(index);
    scrollLog();
}

function act(actions) {
    for (const a of actions) {
        if (a.type === "step") addStep(a.beat, a.index);
        else if (a.type === "final") finishTurn(a.turnId, a.reply);
    }
}

function finishTurn(turnId, reply) {
    const t = state.turns.get(turnId);
    if (!t) return;
    state.turns.delete(turnId);
    if (pacer.instant) {
        // Steps the Theater hasn't played yet, from the same timeline.
        const queue = window.theater?.queue() ?? [];
        for (const b of turnSteps(queue, turnId)) addStep(b, queue.indexOf(b));
    }
    t.wait.remove();
    state.steps = null;
    show(reply);
    state.busy = false;
    $("#chat-form button").disabled = false;
    $("#chat-input").focus();
}

async function busy(fn) {
    state.busy = true;
    $("#chat-form button").disabled = true;
    openSteps();
    const wait = bubble("system", `${state.agentName} sta lavorando… (al ritmo del Teatro)`);
    wait.classList.add("working");
    let reply;
    try {
        reply = await fn();
    } catch (e) {
        wait.remove();
        bubble("system", `Errore: ${e.message}`);
        state.busy = false;
        $("#chat-form button").disabled = false;
        return;
    }
    const turnId = reply.turnId ?? `local_${Date.now()}`;
    state.turns.set(turnId, { wait });
    if (!reply.turnId) return finishTurn(turnId, reply);
    if (pacer.instant) setTimeout(() => act(pacer.onReply(turnId, reply)), 300); // let late stream lines land
    else act(pacer.onReply(turnId, reply));
    setTimeout(() => {
        const queued = (window.theater?.queue() ?? []).some((b) => b.final && b.turnId === turnId);
        if (!queued) act(pacer.flush(turnId));
    }, FALLBACK_MS);
}

async function resolve(card, pauseId, approve, scopes) {
    if (state.busy) return;
    card.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    card.append(el("p", "decision", approve ? "Marta: sì" : "Marta: no"));
    await busy(() => api("/api/chat/resolve", { pauseId, approve, scopes }));
}

async function send(text) {
    if (state.busy || !text.trim()) return;
    // An open card is abandoned by writing something else: the action does not happen.
    document.querySelectorAll("#chat-log .card:not(.closed)").forEach((c) => {
        c.classList.add("closed");
        c.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    });
    bubble("user", text);
    $("#chat-input").value = "";
    await busy(() => api("/api/chat/message", { text }));
}

function renderSettings() {
    const i = state.info;
    const opts = (sel, list, cur) => {
        sel.innerHTML = "";
        for (const o of list) sel.add(new Option(o.name, o.id, false, o.id === cur));
    };
    opts($("#chat-agent"), i.agents, i.settings.agent);
    opts($("#chat-brand"), i.brands, i.settings.brand);
    opts($("#chat-brain"), [{ id: "anthropic", name: `Modello (${i.model})` }, { id: "rules", name: "Regole (demo ripetibile)" }], i.settings.brain);
    $("#chat-brain").options[0].disabled = !i.llmAvailable;
    state.agentName = i.agents.find((a) => a.id === i.settings.agent)?.name ?? "Assistente";
    $("#chat-note").textContent = i.llmAvailable
        ? i.settings.brain === "anthropic"
            ? `Risponde il modello ${i.model}. Ogni messaggio ha un limite di azioni e di tempo.`
            : "Modalità a regole: circa dieci frasi tipiche, risposte ripetibili."
        : "Chiave ANTHROPIC_API_KEY non configurata: la chat usa la modalità a regole.";
    const box = $("#chat-suggest");
    box.innerHTML = "";
    for (const s of i.suggestions ?? []) {
        const b = el("button", "chip", s);
        b.type = "button";
        b.addEventListener("click", () => send(s));
        box.append(b);
    }
}

async function restart(settings = {}) {
    if (state.busy) return;
    state.busy = true;
    try {
        state.info = await api("/api/chat/restart", { agent: $("#chat-agent").value || undefined, brand: $("#chat-brand").value || undefined, brain: $("#chat-brain").value || undefined, ...settings });
        renderSettings();
        $("#chat-log").innerHTML = "";
        state.steps = null;
        state.turns.clear();
        state.shownSteps.clear();
        bubble("system", `Nuova chat con ${state.agentName} su ${state.info.brands.find((b) => b.id === state.info.settings.brand)?.name}. L'ambiente è tornato ai dati iniziali.`);
    } catch (e) {
        bubble("system", `Errore: ${e.message}`);
    } finally {
        state.busy = false;
    }
}

async function init() {
    try {
        const script = await (await fetch("theater-script.json")).json();
        state.scopeLabels = script.scopes ?? {};
    } catch {
        // labels are cosmetic
    }
    try {
        const doc = await (await fetch("/api/config")).json();
        state.scopeHints = doc.scopeHints ?? {};
    } catch {
        // hints are cosmetic
    }
    state.info = await api("/api/chat");
    renderSettings();
    bubble("system", "Scrivi come se fossi Marta, oppure scegli una frase qui sotto.");
    $("#chat-form").addEventListener("submit", (e) => {
        e.preventDefault();
        send($("#chat-input").value);
    });
    $("#chat-restart").addEventListener("click", () => restart());
    $("#chat-instant").addEventListener("change", (e) => act(pacer.setInstant(e.target.checked)));
    document.addEventListener("theater:beat", (e) => act(pacer.onBeatStart(e.detail.beat, e.detail.index)));
    document.addEventListener("theater:act", () => {
        state.shownSteps.clear();
        // The stage was cleared (reset elsewhere, new act): answers waiting for it show now.
        for (const turnId of [...state.turns.keys()]) act(pacer.flush(turnId));
    });
    document.addEventListener("theater:focus", (e) => {
        const li = state.shownSteps.get(e.detail.index);
        if (!li) return;
        li.scrollIntoView({ block: "nearest", behavior: "smooth" });
        li.classList.remove("flash");
        void li.offsetWidth;
        li.classList.add("flash");
    });
    for (const id of ["#chat-agent", "#chat-brand", "#chat-brain"]) $(id).addEventListener("change", () => restart());
}

init();
