// Chat with Marta's assistant: a column on the right of the screen, its width set by the splitter,
// closable to a single input along the bottom. Text from the assistant and the Company is always shown as text,
// never as HTML. Product, cart and order cards are drawn here from the structured data the agent's
// code returns with the reply (never from the model's text); their buttons write a sentence in the
// chat, so every action goes through the agent and the shop like a typed one. Consent and confirmation
// cards are answered here by Marta, not by the assistant. The protocol steps are in the diagram;
// the answer (or card) shows when the diagram draws the turn's last line, so pause, step and speed
// apply to both. "Instant" shows it without waiting.
import { createChatPacer } from "./sequence-core.js";

const $ = (s) => document.querySelector(s);
// inflight: a request to the agent is running; turns: answers waiting for the diagram's last line.
const state = { info: null, inflight: null, scopeLabels: {}, scopeHints: {}, turns: new Map(), examplesOpen: false };
const pacer = createChatPacer();
const FALLBACK_MS = 5000; // the answer is back but the diagram is not there yet: speed it up, then draw it

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}

async function api(path, body) {
    // Every call names this window's run (panel.js).
    const headers = { "x-panel-client": window.panelClient };
    const res = await fetch(path, body === undefined ? { headers } : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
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
            if (state.scopeHints[s] === "irreversible") l.append(el("span", "warn", " · cannot be undone"));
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
    const { c, yes, no } = card("consent", "The store asks for Marta's permission", p.signedIn ? `${p.reason} Marta is already signed in on Aurora: she only chooses the permissions there.` : `${p.reason} Marta signs in on Aurora and chooses the permissions there: the password never goes through the agent.`, p.signedIn ? "Review on Aurora" : "Sign in on Aurora");
    const list = el("ul", "scopes");
    for (const s of p.scopes) {
        const li = el("li", "", label(s));
        if (state.scopeHints[s] === "irreversible") li.append(el("span", "warn", " · cannot be undone"));
        list.append(li);
    }
    c.querySelector(".row").before(list);
    yes.addEventListener("click", () => openSignIn(c, p, yes));
    no.addEventListener("click", () => resolve(c, p.id, false));
    return c;
}

// The shop's login page, simulated in the panel: Marta's username, the permissions to tick, then
// "Authorize" or "Decline". On "Authorize" the server signs in for real (PAR, login and consent on
// the issuer) with the ticked scopes; the panel never sees the password, a code or a token.
function openSignIn(c, p, opener) {
    const d = $("#signin");
    $("#signin-host").textContent = state.issuerHost ?? "";
    $("#signin-agent").textContent = `${state.info?.agent ?? "The agent"} wants to connect to your Aurora account`;
    $("#signin-agent-2").textContent = `Signed in as ${state.info?.user ?? "Marta"}. Choose what ${state.info?.agent ?? "the agent"} may do.`;
    // Two separate moments, as on the real pages: first Marta signs in, then she grants permissions.
    const loginStep = $("#signin-step-login");
    const consentStep = $("#signin-step-consent");
    // Already signed in on Aurora in this run: only the permissions page.
    loginStep.hidden = Boolean(p.signedIn);
    consentStep.hidden = !p.signedIn;
    $("#signin-next").onclick = () => {
        loginStep.hidden = true;
        consentStep.hidden = false;
        consentStep.querySelector("button.primary").focus();
    };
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
        if ((p.needed ?? p.scopes).includes(s)) l.append(el("span", "hint", " · needed now"));
        if (state.scopeHints[s] === "irreversible") l.append(el("span", "warn", " · cannot be undone"));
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
    (p.signedIn ? consentStep.querySelector("button.primary") : $("#signin-next")).focus();
}

function confirmCard(p) {
    const { c, yes, no } = card("confirm", "Confirm?", p.summary, "Confirm");
    c.append(el("p", "muted", "Text prepared by the code from the order's data, not by the model."));
    yes.addEventListener("click", () => resolve(c, p.id, true));
    no.addEventListener("click", () => resolve(c, p.id, false));
    return c;
}

// ---- cards from the shop's data --------------------------------------------------------------

const money = (p) => `${Number(p.amount).toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${p.currency}`;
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
    const add = el("button", "primary", "Add to cart");
    add.type = "button";
    const one = p.sizes.length === 1 && p.sizes[0].code === "U";
    let chosen = one ? p.sizes[0] : null;
    if (one) c.append(el("p", "muted", "One size"));
    else {
        const sizes = el("div", "sizes");
        sizes.setAttribute("role", "group");
        sizes.setAttribute("aria-label", `Sizes of ${p.name}`);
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
    add.addEventListener("click", () => send(one ? `Add ${p.name} to the cart` : `Add ${p.name} in size ${chosen.code} to the cart`));
    c.append(add);
    return c;
}

function cartCard(cart) {
    const c = el("article", "shop-card cart");
    c.append(el("h4", "", "Cart"));
    const list = el("ul", "lines");
    for (const i of cart.items) {
        const li = el("li");
        li.append(photo(i.image, i.name, "thumb"), el("span", "what", `${i.name} (${i.size})`), el("span", "qty", `× ${i.quantity}`), el("span", "amount", money({ amount: i.price.amount * i.quantity, currency: i.price.currency })));
        list.append(li);
    }
    c.append(list, el("p", "total", `Total ${money(cart.total)}`));
    if (cart.items.length) {
        const go = el("button", "primary", "Proceed to checkout");
        go.type = "button";
        go.addEventListener("click", ask("Proceed to checkout"));
        c.append(go);
    }
    return c;
}

function ordersCard(orders) {
    const box = el("div", "shop-cards stack");
    for (const o of orders) {
        const c = el("article", "shop-card order");
        c.append(el("h4", "", `Order #${o.orderId}`), el("p", "muted", `${o.placedAt} · ${o.status}`));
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

// "Return" opens the reasons; a reason sends one sentence with item, order and reason, so the
// assistant goes straight to the return's confirmation.
const RETURN_REASONS = ["Wrong size", "Faulty", "I don't like it"];
function returnButtons(i, o) {
    const r = el("button", "secondary", "Return");
    r.type = "button";
    r.setAttribute("aria-label", `Return ${i.name} from order ${o.orderId}`);
    r.setAttribute("aria-expanded", "false");
    const reasons = el("div", "reasons");
    reasons.setAttribute("role", "group");
    reasons.setAttribute("aria-label", `Reason for returning ${i.name}`);
    reasons.hidden = true;
    for (const why of RETURN_REASONS) {
        const b = el("button", "secondary", why);
        b.type = "button";
        b.addEventListener("click", ask(`Return ${i.name} from order ${o.orderId}, ${why.toLowerCase()}`));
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
    c.append(el("h4", "", "Return label"), el("p", "muted", `Return ${l.returnId}: print it and stick it on the parcel.`));
    const a = el("a", "button primary", "Open label");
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
            row.setAttribute("aria-label", "Products");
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
    if (r.stopped) bubble("banner", `Agent stopped: ${r.stopped.message}`);
    if (r.error) {
        const li = bubble("banner", r.error);
        if (state.info?.settings.brain === "anthropic") {
            const b = el("button", "secondary", "Switch to the rules engine");
            b.type = "button";
            b.addEventListener("click", () => restart({ brain: "rules" }));
            li.append(b);
        }
    }
    if (r.pause) {
        setOpen(true); // Marta must see the card, even with the chat closed
        const li = bubble("agent", r.pause.kind === "consent" ? "To continue I need your permission." : "Before going ahead I ask for your confirmation.");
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
        bubble("banner", `Error: ${e.message}`);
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
        text = `Your answer is needed: ${card.classList.contains("consent") ? "consent" : "confirmation"}`;
        kind = "answer";
    } else if (state.inflight) {
        const s = Math.floor((Date.now() - state.inflight) / 1000);
        text = `${state.info?.settings.brain === "anthropic" ? "The model is thinking" : "The agent is working"} · ${s} s`;
    } else if (!p.playing && p.behind > 0) {
        text = "Paused · press ▶";
        kind = "paused";
    } else if (p.behind > 0) text = `Diagram at step ${p.drawn} of ${p.total}`;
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
    c.append(el("p", "decision", approve ? "Marta: yes" : "Marta: no"));
    await busy(() => api("/api/chat/resolve", { pauseId, approve, scopes }));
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
    await busy(() => api("/api/chat/message", { text }));
}

function renderSettings() {
    const i = state.info;
    const opts = (sel, list, cur) => {
        sel.innerHTML = "";
        for (const o of list) sel.add(new Option(o.name, o.id, false, o.id === cur));
    };
    opts($("#chat-brain"), [{ id: "anthropic", name: i.llmAvailable ? `Model (${i.model})` : "Model (key not configured)" }, { id: "rules", name: "Rules (repeatable demo)" }], i.settings.brain);
    $("#chat-brain").options[0].disabled = !i.llmAvailable;
    opts($("#chat-catalog"), [{ id: "openapi", name: "OpenAPI" }, { id: "mcp", name: i.mcpAvailable ? "MCP" : "MCP (not offered by the store)" }], i.settings.catalogChannel);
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
// "Examples" button reopens them. Off during a turn.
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
        bubble("banner", `Error: ${e.message}`);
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
    t.setAttribute("aria-label", on ? "Collapse the chat" : "Open the chat");
    document.body.classList.toggle("chat-open", on);
    applyHeight();
}

// ---- the chat's width: a splitter between the diagram (left) and the chat (right) ----------

const WIDTH_KEY = "poppy.chatWidth"; // this browser only; storage may be unavailable
const MIN_CHAT = 320; // px: the cards and the input
const MIN_DIAGRAM = 480; // px: the column heads and their arrows
const DEFAULT_SHARE = 0.38; // of the window, until Marta drags the splitter
let chatWidth = 0;
let chosenWidth = false;

function clampWidth(w) {
    const max = Math.max(MIN_CHAT, window.innerWidth - MIN_DIAGRAM);
    return Math.round(Math.min(max, Math.max(MIN_CHAT, w)));
}

// Open: the chat is a column on the right (--chat-w). Closed: only its input, along the bottom
// (--chat-h), and the diagram takes the full width.
function applyHeight() {
    document.documentElement.style.setProperty("--chat-w", `${chatWidth}px`);
    document.documentElement.style.setProperty("--chat-h", `${$("#chat-form").offsetHeight + 1}px`);
    const s = $("#chat-splitter");
    s.setAttribute("aria-valuenow", String(chatWidth));
    s.setAttribute("aria-valuemin", String(MIN_CHAT));
    s.setAttribute("aria-valuemax", String(clampWidth(Infinity)));
}

function saveHeight() {
    chosenWidth = true;
    try {
        localStorage.setItem(WIDTH_KEY, String(chatWidth));
    } catch {
        // private window or storage off: the width lasts until reload
    }
}

function initHeight() {
    let stored;
    try {
        stored = Number(localStorage.getItem(WIDTH_KEY)) || undefined;
    } catch {
        stored = undefined;
    }
    chosenWidth = stored !== undefined;
    chatWidth = clampWidth(stored ?? window.innerWidth * DEFAULT_SHARE);
    const s = $("#chat-splitter");
    s.addEventListener("pointerdown", (e) => {
        s.setPointerCapture(e.pointerId);
        document.body.classList.add("resizing");
        const move = (ev) => {
            chatWidth = clampWidth(window.innerWidth - ev.clientX);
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
        if (e.key === "ArrowLeft") chatWidth = clampWidth(chatWidth + step);
        else if (e.key === "ArrowRight") chatWidth = clampWidth(chatWidth - step);
        else return;
        e.preventDefault();
        applyHeight();
        saveHeight();
    });
    window.addEventListener("resize", () => {
        chatWidth = clampWidth(chosenWidth ? chatWidth : window.innerWidth * DEFAULT_SHARE);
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
    // The diagram was emptied (make reset, new act): answers waiting for it show now.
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
