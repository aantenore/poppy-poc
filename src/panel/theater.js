// Theater view: the same live events as the sequence diagram, played as characters talking to
// each other. Phrases come from theater-script.json through theater-core.js; this file only draws.
import { ICONS } from "./cast-icons.js";
import { advancePlayer, beatLabel, createPlayer, createTheater, createTimeline, wrapText } from "./theater-core.js";

const NS = "http://www.w3.org/2000/svg";
const $ = (s) => document.querySelector(s);
// Milliseconds at speed 1: the message travels, then the bubble stays readable.
const TIMING = { travel: 850, hold: 1500, replyHold: 1100, thought: 1700 };
const BUBBLE_CHARS = 34;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");


const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const el = (tag, attrs = {}, html = "") => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (html) n.innerHTML = html;
    return n;
};

let theater;
let timeline;
let pos = new Map();
const player = Object.assign(createPlayer(), { queue: [], last: 0 });
const lastRef = new Map();
const titles = new Map();
let act = "";

const visible = () => !document.hidden;
const travelMs = () => (reducedMotion.matches ? 0 : TIMING.travel);
const holdMs = (b) => (b.kind === "thought" ? TIMING.thought : b.kind === "reply" ? TIMING.replyHold : TIMING.hold);
const timing = { travel: (b) => (b.kind === "thought" ? 0 : travelMs()), hold: holdMs };
const MAX_FRAME_MS = 100; // after a hidden tab, resume instead of jumping ahead
// Other views (the chat) follow the same beats.
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

// ---- stage ---------------------------------------------------------------------------------

// Three zones, left to right: Marta's side, the shop's border (Poppy), inside Aurora. The shape and
// colour of each actor say what it is: a person (circle), an AI agent (rounded square), a system
// (square).
const SHAPE = {
    person: (c) => `<circle class="halo" cx="${c.x}" cy="${c.y}" r="40"/><circle class="disc" cx="${c.x}" cy="${c.y}" r="32"/>`,
    agent: (c) => `<rect class="halo" x="${c.x - 39}" y="${c.y - 39}" width="78" height="78" rx="22"/><rect class="disc" x="${c.x - 31}" y="${c.y - 31}" width="62" height="62" rx="18"/>`,
    system: (c) => `<rect class="halo" x="${c.x - 38}" y="${c.y - 38}" width="76" height="76" rx="6"/><rect class="disc" x="${c.x - 30}" y="${c.y - 30}" width="60" height="60" rx="4"/>`,
};

function buildStage(script) {
    const svg = $("#th-stage");
    const { width: W, height: H } = script.stage;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = "";
    const zones = el("g", { id: "th-zones" });
    for (const z of script.zones ?? []) {
        zones.append(el("rect", { class: `zone z-${z.id}`, x: z.x + 3, y: 3, width: z.width - 6, height: H - 6, rx: 10 }));
        zones.append(el("text", { class: "zone-label", x: z.x + z.width / 2, y: 26, "text-anchor": "middle" }, esc(z.label)));
    }
    const o = script.outsideBox;
    if (o) {
        zones.append(el("rect", { class: "zone z-outside", x: o.x, y: o.y, width: o.width, height: o.height, rx: 8 }));
        zones.append(el("text", { class: "zone-label small", x: o.x + o.width / 2, y: o.y + 16, "text-anchor": "middle" }, esc(o.label)));
    }
    svg.append(zones);
    for (const id of ["th-links", "th-actors", "th-outcomes", "th-fx"]) svg.append(el("g", { id }));
    pos = new Map(script.cast.map((c) => [c.id, c]));
    for (const c of script.cast) {
        const a = theater.actor(c.id);
        const g = el("g", { class: `actor k-${c.kind}`, "data-actor": c.id, tabindex: "0", role: "button", "aria-label": `${c.name}, ${a.tag}: ${c.role}. Apri i dettagli dell'ultimo messaggio` });
        g.innerHTML = `<title>${esc(c.name)} · ${esc(a.tag)} · ${esc(c.role)}</title>${(SHAPE[c.kind] ?? SHAPE.system)(c)}
<g class="icon" transform="translate(${c.x - 18} ${c.y - 18}) scale(1.5)">${ICONS[c.icon] ?? ICONS.person}</g>
<text class="name" x="${c.x}" y="${c.y + 54}" text-anchor="middle">${esc(c.name)}</text>
<text class="kind-tag" x="${c.x}" y="${c.y + 70}" text-anchor="middle">${esc(a.tag)}</text>`;
        $("#th-actors").append(g);
    }
    const kinds = Object.entries(script.kinds ?? {}).map(([k, v]) => `<span class="lg k-${k}"><i class="sh-${k}"></i><b>${esc(v.label)}</b> <span class="muted">${esc(v.hint)}</span></span>`);
    const arrows = ["poppy", "service", "chat"].map((ch) => `<span class="lg"><svg width="34" height="10" aria-hidden="true"><line class="link ${ch}" x1="1" y1="5" x2="33" y2="5"/></svg>${esc(script.channels?.[ch] ?? ch)}</span>`);
    $("#th-legend").innerHTML = `<div class="lg-row">${kinds.join("")}</div><div class="lg-row">${arrows.join("")}</div>`;
}

function bubble(beat) {
    const c = pos.get(beat.from);
    const { width: W } = theaterScript.stage;
    const lines = wrapText(beat.text, BUBBLE_CHARS).slice(0, 4);
    const w = Math.min(340, Math.max(...lines.map((l) => l.length)) * 8.4 + 26);
    const h = lines.length * 20 + 16;
    let y = c.y - 82 - h; // above the outcome badge
    const below = y < 4;
    if (below) y = c.y + 66;
    const x = Math.min(Math.max(4, c.x - w / 2), W - 4 - w);
    const g = el("g", { class: `bubble ${beat.kind}`, "data-beat": String(player.i) });
    const tail = below ? `${c.x - 8},${y} ${c.x + 8},${y} ${c.x},${y - 10}` : `${c.x - 8},${y + h} ${c.x + 8},${y + h} ${c.x},${y + h + 10}`;
    g.innerHTML = `<polygon points="${tail}"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/>` + lines.map((l, n) => `<text x="${x + 13}" y="${y + 26 + n * 20}">${esc(l)}</text>`).join("");
    return g;
}

function pill(beat) {
    const label = beat.kind === "reply" ? (beat.outcome?.ok === false ? "✗ risposta" : "✓ risposta") : beat.badge;
    const w = label.length * 7.4 + 22;
    const g = el("g", { class: `pill ${beat.kind} ${beat.channel ?? ""} ${beat.outcome?.ok === false ? "ko" : "ok"}`, "data-beat": String(player.i) });
    g.innerHTML = `<rect x="${-w / 2}" y="-12" width="${w}" height="24" rx="12"/><text x="0" y="5" text-anchor="middle">${esc(label)}</text>`;
    return g;
}

function setOutcome(id, outcome) {
    $(`#th-outcomes [data-for="${id}"]`)?.remove();
    if (!outcome) return;
    const c = pos.get(id);
    const label = outcome.ok ? `✓ ${outcome.reason || "ok"}` : `✗ ${outcome.reason}`;
    const w = Math.min(300, label.length * 7.6 + 20);
    const x = Math.min(Math.max(4, c.x - w / 2), theaterScript.stage.width - 4 - w);
    const g = el("g", { class: `outcome ${outcome.ok ? "ok" : "ko"}`, "data-for": id });
    g.innerHTML = `<rect x="${x}" y="${c.y - 70}" width="${w}" height="24" rx="6"/><text x="${x + w / 2}" y="${c.y - 53}" text-anchor="middle">${esc(label)}</text>`;
    $("#th-outcomes").append(g);
}

// ---- playback ------------------------------------------------------------------------------

const nameOf = (id) => pos.get(id)?.name;
const kindOf = (id) => pos.get(id)?.kind;
const names = (b) => beatLabel(b, nameOf, kindOf);

function startBeat(b, index) {
    document.querySelectorAll("#th-actors .actor.on").forEach((n) => n.classList.remove("on"));
    for (const id of [b.from, b.to]) $(`#th-actors [data-actor="${id}"]`)?.classList.add("on");
    lastRef.set(b.from, b.ref);
    lastRef.set(b.to, b.ref);
    const fx = $("#th-fx");
    fx.innerHTML = "";
    $("#th-links").innerHTML = "";
    if (b.kind !== "thought") {
        const a = pos.get(b.from), z = pos.get(b.to);
        $("#th-links").append(el("line", { class: `link ${b.kind} ${b.channel ?? ""}`, x1: a.x, y1: a.y, x2: z.x, y2: z.y }));
        fx.append(pill(b));
    }
    fx.append(bubble(b));
    const extra = b.badge ? ` (porta: ${b.badge})` : "";
    $("#th-caption").innerHTML = `<b>${esc(names(b))}:</b> ${esc(b.text)}<span class="muted">${esc(extra)}</span>`;
    const li = document.createElement("li");
    li.dataset.beat = String(index);
    li.innerHTML = `<button type="button" data-beat="${index}"><b>${esc(names(b))}:</b> ${esc(b.text)}${b.outcome && !b.outcome.ok ? ` <span class="ko">✗ ${esc(b.outcome.reason)}</span>` : ""}</button>`;
    $("#th-script").append(li);
    li.scrollIntoView?.({ block: "nearest" });
    moveBeat(0);
    tell("theater:beat", { index, beat: b, label: names(b) });
}

function moveBeat(p) {
    const b = player.current;
    const node = $("#th-fx .pill");
    if (node && b) {
        const a = pos.get(b.from), z = pos.get(b.to);
        const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
        node.setAttribute("transform", `translate(${a.x + (z.x - a.x) * e} ${a.y + (z.y - a.y) * e})`);
    }
}

// The last line stays on stage (useful when paused) until the next one starts.
function tick(now) {
    const dt = Math.min(MAX_FRAME_MS, player.last ? now - player.last : 0);
    player.last = now;
    if (visible()) {
        for (const ev of advancePlayer(player, player.queue, dt, timing)) {
            if (ev.type === "start") startBeat(ev.beat, ev.index);
            else if (ev.type === "arrive" && ev.beat.outcomeOn) setOutcome(ev.beat.outcomeOn, ev.beat.outcome);
            else if (ev.type === "paused") renderControls();
        }
        const b = player.current;
        if (b) {
            const travel = timing.travel(b);
            moveBeat(travel ? Math.min(1, player.elapsed / travel) : 1);
        }
    }
    renderQueue();
    requestAnimationFrame(tick);
}

function renderQueue() {
    const left = player.queue.length - player.i - (player.current ? 1 : 0);
    const text = left > 0 ? `${left} messaggi in arrivo` : player.queue.length ? "in pari" : "";
    if ($("#th-queue").textContent !== text) $("#th-queue").textContent = text;
}

function renderControls() {
    const btn = $("#th-play");
    btn.textContent = player.playing ? "Pausa" : "Riprendi";
    btn.setAttribute("aria-pressed", String(!player.playing));
}

function clearStage() {
    player.current = null;
    $("#th-fx").innerHTML = "";
    $("#th-links").innerHTML = "";
    $("#th-outcomes").innerHTML = "";
    $("#th-script").innerHTML = "";
    document.querySelectorAll("#th-actors .actor.on").forEach((n) => n.classList.remove("on"));
}

function rewind() {
    clearStage();
    player.i = 0;
    player.current = null;
    player.playing = true;
    $("#th-caption").textContent = player.queue.length ? "Si riparte dall'inizio dello scenario." : "Nessuno scenario da riavvolgere: premi Esegui.";
    renderControls();
}

function newAct(id) {
    timeline = createTimeline(theater);
    player.queue = timeline.queue;
    rewind();
    act = id === "*" ? "" : `${id} · ${titles.get(id) ?? ""}`;
    tell("theater:act", { id });
    $("#th-act").textContent = act;
    $("#th-caption").textContent = act ? `Inizia ${act}.` : "Ambiente ripristinato.";
}

// Beats already on stage stay put; the timeline orders the rest.
function add(kind, value) {
    timeline.setPlayed(player.i + (player.current ? 1 : 0));
    if (kind === "call") timeline.addCall(value);
    else if (kind === "chat") timeline.addChat(value);
    else timeline.addAudit(value);
}

function inspect(ref) {
    if (ref && (ref.kind === "call" || ref.kind === "audit")) window.panel?.inspect(ref.kind, ref.data);
}

// ---- wiring --------------------------------------------------------------------------------

let theaterScript;

async function init() {
    theaterScript = await (await fetch("theater-script.json")).json();
    theater = createTheater(theaterScript);
    timeline = createTimeline(theater);
    player.queue = timeline.queue;
    buildStage(theaterScript);
    try {
        for (const s of await (await fetch("/api/scenarios")).json()) titles.set(s.id, s.title);
    } catch {
        // titles are cosmetic
    }
    titles.set("CHAT", "Chat con l'assistente");

    document.addEventListener("panel:stream", (ev) => {
        const item = ev.detail;
        if (item.kind === "scenario" && (item.status === "running" || item.status === "reset")) newAct(item.id);
        else if (item.kind === "scenario") $("#th-act").textContent = `${act} · ${item.status === "ok" ? "concluso" : "fallito"}`;
        else if (item.kind === "call") add("call", item.call);
        else if (item.kind === "audit") add("audit", item.event);
        else if (item.kind === "chat") add("chat", item);
    });

    $("#th-play").addEventListener("click", () => {
        player.playing = !player.playing;
        player.step = false;
        renderControls();
    });
    $("#th-step").addEventListener("click", () => {
        player.playing = false;
        player.step = true;
        if (player.current) player.elapsed = travelMs(); // finish the message in flight quickly
        renderControls();
    });
    $("#th-rewind").addEventListener("click", rewind);
    $("#th-expand").addEventListener("click", (e) => {
        const on = $("#center").classList.toggle("expanded");
        e.target.textContent = on ? "Riduci" : "Espandi";
        e.target.setAttribute("aria-pressed", String(on));
    });
    $("#th-speed").addEventListener("change", (e) => (player.speed = Number(e.target.value) || 1));

    const onClick = (e) => {
        const beat = e.target.closest?.("[data-beat]");
        if (beat) {
            focus(Number(beat.dataset.beat));
            tell("theater:focus", { index: Number(beat.dataset.beat) });
            return inspect(player.queue[Number(beat.dataset.beat)]?.ref);
        }
        const actor = e.target.closest?.("[data-actor]");
        if (actor) inspect(lastRef.get(actor.dataset.actor));
    };
    $("#th-stage").addEventListener("click", onClick);
    $("#th-script").addEventListener("click", onClick);
    $("#th-stage").addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick(e);
        }
    });
    // The chat points at a step: light up who talks to whom, and the line in the script.
    document.addEventListener("chat:focus", (e) => focus(e.detail?.index));
    // Shared with the chat and the technical views: one vocabulary for who is who.
    window.theater = {
        queue: () => player.queue,
        label: names,
        nameOf,
        actor: (id) => theater.actor(id),
        actorOfLabel: (label) => theater.actor(theater.characterFor(label)),
        channels: theaterScript.channels,
    };
    renderControls();
    requestAnimationFrame(tick);
}

function focus(index) {
    document.querySelectorAll("#th-actors .actor.hl, #th-script li.hl").forEach((n) => n.classList.remove("hl"));
    $("#th-links .focus")?.remove();
    const b = index === undefined || index === null ? undefined : player.queue[index];
    if (!b) return;
    for (const id of [b.from, b.to]) $(`#th-actors [data-actor="${id}"]`)?.classList.add("hl");
    $(`#th-script li[data-beat="${index}"]`)?.classList.add("hl");
    if (b.from !== b.to) {
        const a = pos.get(b.from), z = pos.get(b.to);
        $("#th-links").append(el("line", { class: "link focus", x1: a.x, y1: a.y, x2: z.x, y2: z.y }));
    }
}

init();
