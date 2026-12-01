// Chat with Marta's assistant: a band at the bottom of the screen, its height set by the splitter,
// closable to a single input. Text from the assistant and the Company is always shown as text,
// never as HTML. Product, cart and order cards are drawn here from the structured data the agent's
// code returns with the reply (never from the model's text); their buttons write a sentence in the
// chat, so every action goes through the agent and the shop like a typed one. Consent and confirmation
// cards are answered here by Marta, not by the assistant. The protocol steps are in the diagram;
// the answer (or card) shows when the diagram draws the turn's last line, so pause, step and speed
// apply to both. "Istantaneo" shows it without waiting.
import { createChatPacer } from "./sequence-core.js";

const $ = (s) => document.querySelector(s);
// inflight: a request to the agent is running; turns: answers waiting for the diagram's last line.
const state = { info: null, inflight: null, scopeLabels: {}, scopeHints: {}, turns: new Map(), examplesOpen: false };
const pacer = createChatPacer();
const FALLBACK_MS = 5000; // the answer is back but the diagram is not there yet: speed it up, then draw it
// This panel's id: lines another panel sent on the same stack are marked as such in the diagram.
window.panelClient = window.panelClient ?? Math.random().toString(36).slice(2, 10);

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

function bubble(who, text) {
    const li = el("li", `msg ${who}`);
    if (who === "agent") li.append(el("span", "av", ""), el("p", "", text));
    else li.append(el("p", "", text));
    $("#chat-log").append(li);
    scrollLog();
    return li;
}

function card(kind, title, body, primary, scopes) {
    const c = el("div", `card ${kind}`);
    c.append(el("h3", "", title), el("p", "", body));
    let list;
    if (scopes) {
        list = el("div", "scopes");
        for (const s of scopes) {
            const l = el("label");
            const cb = el("input");
            cb.type = "checkbox";
            cb.checked = true;
            cb.value = s;
            l.append(cb, ` ${label(s)}`);
            if (state.scopeHints[s] === "irreversible") l.append(el("span", "warn", " · non si può annullare"));
            list.append(l);
        }
        c.append(list);
    }
    const row = el("div", "row");
    const yes = el("button", "primary", primary);
    const no = el("button", "secondary", "No");
    yes.type = no.type = "button";
    row.append(yes, no);
    c.append(row);
    return { c, yes, no, list };
}

function consentCard(p) {
    const { c, yes, no } = card("consent", "Il negozio chiede il permesso di Marta", `${p.reason} Marta accede su Aurora e sceglie lì i permessi: la password non passa dall'agente.`, "Accedi su Aurora");
    const list = el("ul", "scopes");
    for (const s of p.scopes) {
        const li = el("li", "", label(s));
        if (state.scopeHints[s] === "irreversible") li.append(el("span", "warn", " · non si può annullare"));
        list.append(li);
    }
    c.querySelector(".row").before(list);
    yes.addEventListener("click", () => openSignIn(c, p, yes));
    no.addEventListener("click", () => resolve(c, p.id, false));
    return c;
}

// The shop's login page, simulated in the panel: Marta's username, the permissions to tick, then
// "Autorizza" or "Rifiuta". On "Autorizza" the server signs in for real (PAR, login and consent on
// the issuer) with the ticked scopes; the panel never sees the password, a code or a token.
function openSignIn(c, p, opener) {
    const d = $("#signin");
    $("#signin-host").textContent = state.issuerHost ?? "";
    $("#signin-agent").textContent = `${state.info?.agent ?? "L'agente"} vuole collegarsi al tuo account Aurora`;
    $("#signin-user").value = state.info?.user ?? "";
    const box = $("#signin-scopes");
    box.innerHTML = "";
    for (const s of p.scopes) {
        const l = el("label");
        const cb = el("input");
        cb.type = "checkbox";
        cb.checked = true;
        cb.value = s;
        l.append(cb, ` ${label(s)}`);
        if ((p.needed ?? p.scopes).includes(s)) l.append(el("span", "hint", " · serve ora"));
        if (state.scopeHints[s] === "irreversible") l.append(el("span", "warn", " · non si può annullare"));
        box.append(l);
    }
    d.returnValue = "";
    d.onclose = () => {
        d.onclose = null;
        opener.focus();
        const chosen = [...box.querySelectorAll("input:checked")].map((i) => i.value);
        // Nothing ticked is a no, as on the real page.
        if (d.returnValue === "approve") resolve(c, p.id, chosen.length > 0, chosen.length ? chosen : undefined);
        else if (d.returnValue === "deny") resolve(c, p.id, false);
        // Esc: the page was closed without an answer; the card stays open.
    };
    d.showModal();
    d.querySelector("button.primary").focus();
}

function confirmCard(p) {
    const { c, yes, no } = card("confirm", "Confermi?", p.summary, "Conferma");
    c.append(el("p", "muted", "Testo preparato dal codice con i dati dell'ordine, non dal modello."));
    yes.addEventListener("click", () => resolve(c, p.id, true));
    no.addEventListener("click", () => resolve(c, p.id, false));
    return c;
}

// ---- cards from the shop's data --------------------------------------------------------------

const money = (p) => `${Number(p.amount).toLocaleString("it-IT", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${p.currency}`;
// Photos come through the agent's server, which accepts only the shop's own image URLs.
function photo(url, alt, cls) {
    const box = el("div", cls);
    if (url) {
        const img = el("img");
        img.src = `/shop-image?src=${encodeURIComponent(url)}`;
        img.alt = alt;
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => img.remove());
        box.append(img);
    }
    return box;
}
const ask = (text) => () => send(text);

// The shop's description as text. The parts the agent's highlighter matched (text written for AI
// assistants) are marked; such a description is shown whole, the others in two lines that a click opens.
function description(text, spans, flagLabel) {
    const d = el("p", "desc");
    let at = 0;
    for (const s of spans ?? []) {
        const start = Math.max(at, Math.min(text.length, Number(s.start) || 0));
        const end = Math.max(start, Math.min(text.length, Number(s.end) || 0));
        if (start > at) d.append(text.slice(at, start));
        if (end > start) {
            const m = el("mark", "flag", text.slice(start, end));
            if (flagLabel) m.title = flagLabel;
            d.append(m);
        }
        at = end;
    }
    if (at < text.length) d.append(text.slice(at));
    if (!d.querySelector("mark")) {
        d.classList.add("clamp");
        d.addEventListener("click", () => d.classList.toggle("open"));
    }
    return d;
}

function productCard(p, flagLabel) {
    const c = el("article", "shop-card product");
    c.append(photo(p.image, p.name, "photo"), el("h4", "", p.name), el("p", "price", money(p.price)));
    if (typeof p.description === "string" && p.description) c.append(description(p.description, p.flagged, flagLabel));
    const add = el("button", "primary", "Aggiungi al carrello");
    add.type = "button";
    const one = p.sizes.length === 1 && p.sizes[0].code === "U";
    let chosen = one ? p.sizes[0] : null;
    if (one) c.append(el("p", "muted", "Taglia unica"));
    else {
        const sizes = el("div", "sizes");
        sizes.setAttribute("role", "group");
        sizes.setAttribute("aria-label", `Taglie di ${p.name}`);
        for (const s of p.sizes) {
            const b = el("button", "size", s.label);
            b.type = "button";
            b.setAttribute("aria-pressed", "false");
            b.addEventListener("click", () => {
                chosen = s;
                for (const o of sizes.children) o.setAttribute("aria-pressed", String(o === b));
                add.disabled = false;
            });
            sizes.append(b);
        }
        c.append(sizes);
    }
    add.disabled = !chosen;
    add.addEventListener("click", () => send(one ? `Aggiungi ${p.name} al carrello` : `Aggiungi ${p.name} taglia ${chosen.code} al carrello`));
    c.append(add);
    return c;
}

function cartCard(cart) {
    const c = el("article", "shop-card cart");
    c.append(el("h4", "", "Carrello"));
    const list = el("ul", "lines");
    for (const i of cart.items) {
        const li = el("li");
        li.append(photo(i.image, i.name, "thumb"), el("span", "what", `${i.name} (${i.size})`), el("span", "qty", `× ${i.quantity}`), el("span", "amount", money({ amount: i.price.amount * i.quantity, currency: i.price.currency })));
        list.append(li);
    }
    c.append(list, el("p", "total", `Totale ${money(cart.total)}`));
    if (cart.items.length) {
        const go = el("button", "primary", "Procedi al checkout");
        go.type = "button";
        go.addEventListener("click", ask("Procedi al checkout"));
        c.append(go);
    }
    return c;
}

function ordersCard(orders) {
    const box = el("div", "shop-cards stack");
    for (const o of orders) {
        const c = el("article", "shop-card order");
        c.append(el("h4", "", `Ordine #${o.orderId}`), el("p", "muted", `${o.placedAt} · ${o.status}`));
        const list = el("ul", "lines");
        for (const i of o.items) {
            const li = el("li");
            li.append(photo(i.image, i.name, "thumb"), el("span", "what", `${i.name} (${i.size})`));
            if (i.returnable) li.append(...returnButtons(i, o));
            list.append(li);
        }
        c.append(list);
        box.append(c);
    }
    return box;
}

// "Rendi" opens the reasons; a reason sends one sentence with item, order and reason, so the
// assistant goes straight to the return's confirmation.
const RETURN_REASONS = ["Taglia sbagliata", "Difettoso", "Non mi piace"];
function returnButtons(i, o) {
    const r = el("button", "secondary", "Rendi");
    r.type = "button";
    r.setAttribute("aria-label", `Rendi ${i.name} dell'ordine ${o.orderId}`);
    r.setAttribute("aria-expanded", "false");
    const reasons = el("div", "reasons");
    reasons.setAttribute("role", "group");
    reasons.setAttribute("aria-label", `Motivo del reso di ${i.name}`);
    reasons.hidden = true;
    for (const why of RETURN_REASONS) {
        const b = el("button", "secondary", why);
        b.type = "button";
        b.addEventListener("click", ask(`Rendi ${i.name} dell'ordine ${o.orderId}, ${why.toLowerCase()}`));
        reasons.append(b);
    }
    r.addEventListener("click", () => {
        reasons.hidden = !reasons.hidden;
        r.setAttribute("aria-expanded", String(!reasons.hidden));
    });
    return [r, reasons];
}

// The return label: a link opened in a new tab, never shown as bare text.
function labelCard(l) {
    const c = el("article", "shop-card label");
    c.append(el("h4", "", "Etichetta di reso"), el("p", "muted", `Reso ${l.returnId}: stampala e attaccala al pacco.`));
    const a = el("a", "button primary", "Apri etichetta");
    a.href = l.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    c.append(a);
    return c;
}

function cards(list, flagLabel) {
    const li = el("li", "msg cards");
    for (const card of list) {
        if (card.kind === "products" && card.products.length) {
            const row = el("div", "shop-cards row");
            row.setAttribute("aria-label", "Prodotti");
            for (const p of card.products) row.append(productCard(p, flagLabel));
            li.append(row);
        } else if (card.kind === "cart") li.append(cartCard(card));
        else if (card.kind === "orders" && card.orders.length) li.append(ordersCard(card.orders));
        else if (card.kind === "label" && /^https:\/\//.test(card.url)) li.append(labelCard(card));
    }
    if (li.childElementCount) {
        $("#chat-log").append(li);
        scrollLog();
    }
}

function show(r) {
    if (r.reply) bubble("agent", r.reply);
    if (r.cards?.length) cards(r.cards, r.flagged?.label);
    // Written by the agent's code from what this turn did, not by the model.
    if (r.flagged?.note) {
        const li = el("li", "msg code-note");
        li.append(el("p", "", r.flagged.note));
        $("#chat-log").append(li);
        scrollLog();
    }
    if (r.stopped) bubble("banner", `Agente fermato: ${r.stopped.message}`);
    if (r.error) {
        const li = bubble("banner", r.error);
        if (state.info?.settings.brain === "anthropic") {
            const b = el("button", "secondary", "Passa alla modalità a regole");
            b.type = "button";
            b.addEventListener("click", () => restart({ brain: "rules" }));
            li.append(b);
        }
    }
    if (r.pause) {
        setOpen(true); // Marta must see the card, even with the chat closed
        const li = bubble("agent", r.pause.kind === "consent" ? "Per continuare serve il tuo permesso." : "Prima di procedere ti chiedo conferma.");
        li.append(r.pause.kind === "consent" ? consentCard(r.pause) : confirmCard(r.pause));
        li.querySelector(".card button")?.focus();
    }
}

function act(actions) {
    for (const a of actions) if (a.type === "final") finishTurn(a.turnId, a.reply);
}

function finishTurn(turnId, reply) {
    const t = state.turns.get(turnId);
    if (!t) return;
    state.turns.delete(turnId);
    t.wait.remove();
    show(reply);
    window.panel?.busy(false);
    if (!reply.pause) $("#chat-input").focus();
    status();
}

// Every turn ends with a line in the diagram and an answer here, whatever happens: an answer that
// is back waits for its line at most FALLBACK_MS, then the diagram speeds up, then it jumps there;
// a line that never arrived (stream lost) does not hold the answer back.
function settle(turnId) {
    setTimeout(() => {
        if (!state.turns.has(turnId)) return;
        const queued = (window.sequence?.queue() ?? []).some((b) => b.final && b.turnId === turnId);
        if (!queued) return act(pacer.flush(turnId));
        window.sequence?.hurry();
        setTimeout(() => {
            if (state.turns.has(turnId) && window.sequence?.progress().playing) window.sequence.skip();
        }, FALLBACK_MS);
    }, FALLBACK_MS);
}

async function busy(fn) {
    state.inflight = Date.now();
    window.panel?.busy(true);
    $("#chat-form button").disabled = true;
    const wait = bubble("agent", "…");
    wait.classList.add("working");
    status();
    let reply;
    try {
        reply = await fn();
    } catch (e) {
        state.inflight = null;
        wait.remove();
        bubble("banner", `Errore: ${e.message}`);
        // The diagram closes the turn too.
        window.sequence?.addChat({ kind: "chat", at: new Date().toISOString(), turnId: `local_${Date.now()}`, type: "error", agent: state.info?.agent ?? "", text: e.message });
        window.panel?.busy(false);
        $("#chat-form button").disabled = false;
        status();
        return;
    }
    state.inflight = null;
    $("#chat-form button").disabled = false;
    const turnId = reply.turnId ?? `local_${Date.now()}`;
    state.turns.set(turnId, { wait });
    if (!reply.turnId) return finishTurn(turnId, reply);
    if (pacer.instant) setTimeout(() => act(pacer.onReply(turnId, reply)), 300); // let late stream lines land
    else act(pacer.onReply(turnId, reply));
    settle(turnId);
    status();
}

// What is going on, always in words: in the top bar and in the chat's waiting line.
function status() {
    const p = window.sequence?.progress() ?? { drawn: 0, total: 0, behind: 0, playing: true };
    const card = document.querySelector("#chat-log .card:not(.closed) button:not(:disabled)")?.closest(".card");
    let text = "";
    let kind = "";
    if (card) {
        text = `Serve la tua risposta: ${card.classList.contains("consent") ? "consenso" : "conferma"}`;
        kind = "answer";
    } else if (state.inflight) {
        const s = Math.floor((Date.now() - state.inflight) / 1000);
        text = `${state.info?.settings.brain === "anthropic" ? "Il modello sta pensando" : "L'agente lavora"} · ${s} s`;
    } else if (!p.playing && p.behind > 0) {
        text = "In pausa · premi ▶";
        kind = "paused";
    } else if (p.behind > 0) text = `Diagramma al passo ${p.drawn} di ${p.total}`;
    const el = $("#status-text");
    if (el.textContent !== text) el.textContent = text;
    $("#status").dataset.kind = kind;
    $("#sq-skip").hidden = !(p.behind > 0 && !card);
    document.body.classList.toggle("needs-answer", Boolean(card));
    for (const t of state.turns.values()) t.wait.querySelector("p").textContent = text || "…";
    const working = document.querySelector("#chat-log .msg.working p");
    if (working && state.inflight) working.textContent = text;
    suggestions();
}

async function resolve(c, pauseId, approve, scopes) {
    if (state.inflight) return;
    c.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    c.append(el("p", "decision", approve ? "Marta: sì" : "Marta: no"));
    await busy(() => api("/api/chat/resolve", { pauseId, approve, scopes, client: window.panelClient }));
}

async function send(text) {
    if (state.inflight || !text.trim()) return;
    // An answer still waiting for the diagram shows now: the new message starts a new turn.
    if (state.turns.size) window.sequence?.skip();
    for (const id of [...state.turns.keys()]) act(pacer.flush(id));
    setOpen(true);
    // An open card is abandoned by writing something else: the action does not happen.
    document.querySelectorAll("#chat-log .card:not(.closed)").forEach((c) => {
        c.classList.add("closed");
        c.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    });
    bubble("user", text);
    $("#chat-input").value = "";
    await busy(() => api("/api/chat/message", { text, client: window.panelClient }));
}

function renderSettings() {
    const i = state.info;
    const opts = (sel, list, cur) => {
        sel.innerHTML = "";
        for (const o of list) sel.add(new Option(o.name, o.id, false, o.id === cur));
    };
    opts($("#chat-brain"), [{ id: "anthropic", name: i.llmAvailable ? `Modello (${i.model})` : "Modello (chiave non configurata)" }, { id: "rules", name: "Regole (demo ripetibile)" }], i.settings.brain);
    $("#chat-brain").options[0].disabled = !i.llmAvailable;
    opts($("#chat-catalog"), [{ id: "openapi", name: "OpenAPI" }, { id: "mcp", name: i.mcpAvailable ? "MCP" : "MCP (non offerto dal negozio)" }], i.settings.catalogChannel);
    $("#chat-catalog").options[1].disabled = !i.mcpAvailable;
    const box = $("#chat-suggest");
    box.innerHTML = "";
    for (const s of i.suggestions ?? []) {
        const b = el("button", "chip", s);
        b.type = "button";
        b.addEventListener("click", () => {
            state.examplesOpen = false;
            send(s);
        });
        box.append(b);
    }
    suggestions();
}

// Example messages sit above the input while the chat has none of Marta's; later the
// "Esempi" button reopens them. Off during a turn.
function suggestions() {
    const box = $("#chat-suggest");
    const empty = !$("#chat-log .msg.user");
    box.hidden = !box.childElementCount || !(empty || state.examplesOpen);
    const t = $("#chat-examples-toggle");
    t.hidden = !box.childElementCount;
    t.setAttribute("aria-expanded", String(!box.hidden));
    for (const b of box.children) b.disabled = Boolean(state.inflight);
}

async function restart(settings = {}) {
    if (state.inflight) return;
    state.inflight = Date.now();
    try {
        state.info = await api("/api/chat/restart", { brain: $("#chat-brain").value || undefined, ...settings });
        renderSettings();
        $("#chat-log").innerHTML = "";
        state.turns.clear();
    } catch (e) {
        bubble("banner", `Errore: ${e.message}`);
    } finally {
        state.inflight = null;
        status();
    }
}

// Closed, the chat is only its input: the header and the messages step aside.
function setOpen(on) {
    $("#chat").classList.toggle("open", on);
    $(".chat-head").hidden = !on;
    $("#chat-log").hidden = !on;
    const t = $("#chat-toggle");
    t.setAttribute("aria-expanded", String(on));
    t.setAttribute("aria-label", on ? "Riduci la chat" : "Apri la chat");
    document.body.classList.toggle("chat-open", on);
    applyHeight();
}

// ---- the chat's height: a splitter between the diagram and the chat ------------------------

const HEIGHT_KEY = "poppy.chatHeight"; // this browser only; storage may be unavailable
const MIN_CHAT = 160; // px: the input and a few lines
const MIN_DIAGRAM = 160; // px: the column heads and a few rows
const DEFAULT_SHARE = 0.4; // of the window, until Marta drags the splitter
let chatHeight = 0;
let chosenHeight = false;

function barHeight() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar")) || 44;
}

function clampHeight(h) {
    const max = Math.max(MIN_CHAT, window.innerHeight - barHeight() - MIN_DIAGRAM);
    return Math.round(Math.min(max, Math.max(MIN_CHAT, h)));
}

function applyHeight() {
    const open = $("#chat").classList.contains("open");
    const h = open ? chatHeight : $("#chat-form").offsetHeight + 1;
    document.documentElement.style.setProperty("--chat-h", `${h}px`);
    const s = $("#chat-splitter");
    s.setAttribute("aria-valuenow", String(chatHeight));
    s.setAttribute("aria-valuemin", String(MIN_CHAT));
    s.setAttribute("aria-valuemax", String(clampHeight(Infinity)));
}

function saveHeight() {
    chosenHeight = true;
    try {
        localStorage.setItem(HEIGHT_KEY, String(chatHeight));
    } catch {
        // private window or storage off: the height lasts until reload
    }
}

function initHeight() {
    let stored;
    try {
        stored = Number(localStorage.getItem(HEIGHT_KEY)) || undefined;
    } catch {
        stored = undefined;
    }
    chosenHeight = stored !== undefined;
    chatHeight = clampHeight(stored ?? window.innerHeight * DEFAULT_SHARE);
    const s = $("#chat-splitter");
    s.addEventListener("pointerdown", (e) => {
        s.setPointerCapture(e.pointerId);
        document.body.classList.add("resizing");
        const move = (ev) => {
            chatHeight = clampHeight(window.innerHeight - ev.clientY);
            applyHeight();
        };
        const up = () => {
            s.removeEventListener("pointermove", move);
            document.body.classList.remove("resizing");
            saveHeight();
        };
        s.addEventListener("pointermove", move);
        s.addEventListener("pointerup", up, { once: true });
        s.addEventListener("pointercancel", up, { once: true });
    });
    s.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 96 : 24;
        if (e.key === "ArrowUp") chatHeight = clampHeight(chatHeight + step);
        else if (e.key === "ArrowDown") chatHeight = clampHeight(chatHeight - step);
        else return;
        e.preventDefault();
        applyHeight();
        saveHeight();
    });
    window.addEventListener("resize", () => {
        chatHeight = clampHeight(chosenHeight ? chatHeight : window.innerHeight * DEFAULT_SHARE);
        applyHeight();
    });
}

async function init() {
    try {
        const script = await (await fetch("sequence-script.json")).json();
        state.scopeLabels = script.scopes ?? {};
        const doc = await (await fetch("/api/config")).json();
        state.scopeHints = doc.scopeHints ?? {};
        state.issuerHost = new URL(doc.issuer).host;
    } catch {
        // labels and hints are cosmetic
    }
    state.info = await api("/api/chat");
    renderSettings();
    initHeight();
    setOpen(true);
    $("#chat-form").addEventListener("submit", (e) => {
        e.preventDefault();
        send($("#chat-input").value);
    });
    $("#chat-input").addEventListener("focus", () => setOpen(true));
    $("#chat-examples-toggle").addEventListener("click", () => {
        state.examplesOpen = $("#chat-suggest").hidden;
        if (state.examplesOpen) setOpen(true);
        suggestions();
    });
    $("#chat-toggle").addEventListener("click", () => setOpen(!$("#chat").classList.contains("open")));
    $("#chat-restart").addEventListener("click", () => restart());
    $("#chat-instant").addEventListener("change", (e) => act(pacer.setInstant(e.target.checked)));
    document.addEventListener("timeline:beat", (e) => act(pacer.onBeatStart(e.detail.beat, e.detail.index)));
    // The diagram was emptied (reset elsewhere, new act): answers waiting for it show now.
    document.addEventListener("timeline:act", () => {
        for (const turnId of [...state.turns.keys()]) act(pacer.flush(turnId));
    });
    $("#chat-brain").addEventListener("change", () => restart());
    // Same chat and same Session: only the next catalogue search changes channel.
    $("#chat-catalog").addEventListener("change", async () => {
        try {
            state.info = await api("/api/chat/settings", { catalogChannel: $("#chat-catalog").value });
        } catch {
            // the select goes back to the server's value
        }
        renderSettings();
    });
    setInterval(status, 250);
}

init();
