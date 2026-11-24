// Sequence diagram, the whole screen: one column per participant (Marta, her AI agent, the
// gateway, the login, Aurora's assistant, the operator, the internal services as one column that a
// click expands) and one row per interaction, added as the chat or a guided scenario works.
// Phrases come from sequence-script.json through sequence-core.js; this file draws and keeps the
// clock (pause, step, speed) that the chat follows too. Header and body share one coordinate
// system, 1 unit = 1 px, so every lifeline sits under its column name.
import { ICONS } from "./cast-icons.js";
import { advancePlayer, beatLabel, catchUpTarget, createPlayer, createSequence, createTimeline, displayColumn, layoutRows, paceFor, progress, skipPlayer, turnLength, visibleColumns } from "./sequence-core.js";

const NS = "http://www.w3.org/2000/svg";
const $ = (s) => document.querySelector(s);
const ROW = 44;
const HEAD = 64;
const GUTTER = 28; // step numbers
const MIN_COL = 104; // narrower than this, the diagram scrolls sideways
const LABEL_MAX = 48;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const MAX_FRAME_MS = 100; // a slow frame never jumps ahead

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const svgEl = (tag, attrs = {}, html = "") => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (html) n.innerHTML = html;
    return n;
};
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
const clipTo = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

let seq;
let timeline;
let script;
const player = Object.assign(createPlayer(), { queue: [], last: 0 });
const shown = []; // indexes of the beats drawn, in order
const steps = new Map(); // beat index → step number (separators have none)
const seen = new Set(); // characters that took part in the drawn rows
const expanded = new Set(); // column groups shown one column per member
const openRows = new Set(); // group rows shown one row per beat
let rows = [];
let columns = [];
let width = 800;
let pad = 84;
const titles = new Map();
let act = "";
let selected = null;
let related = new Set();
let follow = true; // scroll with the last row until the user scrolls up
let hurry = false; // the chat's answer is waiting: play the rest faster

const isSeparator = (b) => b.ref.kind === "chat" && b.chatType === "user";
// A grouped beat whose group row is closed has no row of its own: it only flashes by.
const folded = (b) => Boolean(b?.group) && !openRows.has(runKey(b));
const pace = (b) => paceFor(b, turnLength(player, player.queue), { ...script.pace, hurry }, folded(b));
const timing = {
    travel: (b) => (reducedMotion.matches ? 0 : pace(b).travel),
    hold: (b) => pace(b).hold,
};
const nameOf = (id) => seq.actor(id)?.name;
const kindOf = (id) => seq.actor(id)?.kind;
const label = (b) => beatLabel(b, nameOf, kindOf);

// The group row a beat belongs to (its run of consecutive beats of the same group).
function runKey(b) {
    const i = player.queue.indexOf(b);
    let start = i;
    while (start > 0 && player.queue[start - 1].group === b.group) start--;
    return `${b.group}:${start}`;
}

// ---- columns and layout ----------------------------------------------------------------------

// The agent and the shop chosen in the settings are always on screen.
function selection() {
    const s = script.selectors;
    return { agent: s.agent[$("#chat-agent")?.value] ?? "demo", brand: s.brand[$("#chat-brand")?.value] ?? "gwOutdoor" };
}

function layout() {
    columns = visibleColumns(script, { selected: selection(), seen, expanded });
    const room = Math.floor($("#sq-scroll").clientWidth || 800);
    pad = room >= 1000 ? 84 : 56; // side margin: the outer names must fit
    width = Math.max(room, GUTTER + 2 * pad + (columns.length - 1) * MIN_COL);
    rows = layoutRows(player.queue, shown, openRows);
}
const colX = (i) => GUTTER + pad + (columns.length > 1 ? (i * (width - GUTTER - 2 * pad)) / (columns.length - 1) : 0);
const xOf = (id) => colX(columns.findIndex((c) => c.id === displayColumn(script, columns, id)));

function info(col) {
    if (col.collapsed) return { title: col.name, kind: "system", kindLabel: script.kinds.system.label, icon: col.icon, zone: "inside" };
    return seq.actor(col.id);
}

// The shop's border (gateway and login) as a faint band behind its columns, header and body alike.
function band(h) {
    const xs = columns.map((c, i) => (info(c).zone === "border" ? colX(i) : null)).filter((x) => x !== null);
    if (!xs.length) return "";
    const half = columns.length > 1 ? (colX(1) - colX(0)) / 2 : 60;
    return `<rect class="border-band" x="${Math.min(...xs) - half}" y="0" width="${Math.max(...xs) - Math.min(...xs) + 2 * half}" height="${h}"/>`;
}

// Person: circle; AI agent: rounded square; system: rectangle. Same shapes as the chat and legend.
const SHAPE = {
    person: (x, y) => `<circle class="disc" cx="${x}" cy="${y}" r="13"/>`,
    agent: (x, y) => `<rect class="disc" x="${x - 13}" y="${y - 13}" width="26" height="26" rx="8"/>`,
    system: (x, y) => `<rect class="disc" x="${x - 15}" y="${y - 11}" width="30" height="22" rx="3"/>`,
};

// An svg drawn at 1 unit = 1 px: width, height and viewBox always agree.
function size(svg, w, h) {
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
}

function drawHead() {
    const svg = $("#sq-head");
    size(svg, width, HEAD);
    svg.innerHTML = band(HEAD);
    columns.forEach((col, i) => {
        const a = info(col);
        const x = colX(i);
        const group = col.group ? script.columns.find((c) => c.group === col.group) : undefined;
        const toggle = group ? { tabindex: "0", role: "button", "data-group": col.group, "aria-expanded": String(!col.collapsed), "aria-label": `${group.name}: ${col.collapsed ? "mostra un servizio per colonna" : "raggruppa i servizi"}` } : {};
        const g = svgEl("g", { class: `col k-${a.kind}${group ? " group" : ""}`, "data-col": col.id, ...toggle });
        const name = col.collapsed ? `${a.title} ▸` : group ? `${a.title} ◂` : a.title;
        g.innerHTML = `<title>${esc(a.title)}${a.sub ? ` · ${esc(a.sub)}` : ""} · ${esc(a.kindLabel)}${group ? ` · ${col.collapsed ? "clic per espandere" : "clic per raggruppare"}` : ""}</title>${SHAPE[a.kind](x, 18)}
<g class="icon" transform="translate(${x - 7} 11) scale(0.58)">${ICONS[a.icon] ?? ICONS.person}</g>
<text class="name" x="${x}" y="45" text-anchor="middle">${esc(clipTo(name, 22))}</text>
<text class="kind-tag" x="${x}" y="58" text-anchor="middle">${esc(a.kindLabel)}</text>`;
        svg.append(g);
    });
}

// The body is never shorter than the visible area: lifelines run from the header to the bottom.
function bodyHeight() {
    const visible = $("#sq-scroll").clientHeight - HEAD;
    return Math.max(visible, rows.length * ROW + 120);
}

function drawBody() {
    const svg = $("#sq-body");
    const h = bodyHeight();
    size(svg, width, h);
    svg.innerHTML = `<defs><marker id="sq-ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="context-stroke"/></marker></defs>${band(h)}`;
    const lanes = svgEl("g", { class: "lanes" });
    columns.forEach((col, i) => lanes.append(svgEl("line", { class: "lane", x1: colX(i), y1: 0, x2: colX(i), y2: h })));
    svg.append(lanes);
    rows.forEach((r, n) => svg.append(r.type === "group" ? groupRow(r, n) : row(r.index, n, false)));
    paint();
    $("#sq-empty").hidden = shown.length > 0;
}

let drawnFor = 0; // the scroll area's inner width the columns were laid out for

function redraw(again = true) {
    layout();
    drawnFor = $("#sq-scroll").clientWidth;
    drawHead();
    drawBody();
    // Drawing can add or remove the scrollbar, which changes the inner width: lay out again.
    if (again && $("#sq-scroll").clientWidth !== drawnFor) redraw(false);
}

// Small rounded badges in a line starting at x (or ending at x when `side` is "before").
function badges(x, y, list, side) {
    const items = list.filter(Boolean).map(({ text, cls }) => ({ text, cls, w: text.length * 6.2 + 14 }));
    if (!items.length) return "";
    const total = items.reduce((n, i) => n + i.w + 4, 0) - 4;
    let left = side === "after" ? x : x - total;
    left = Math.min(Math.max(GUTTER + 2, left), width - 4 - total);
    return items
        .map((i) => {
            const out = `<g class="pill ${i.cls}"><rect x="${left}" y="${y - 8}" width="${i.w}" height="16" rx="8"/><text x="${left + i.w / 2}" y="${y + 3.5}" text-anchor="middle">${esc(i.text)}</text></g>`;
            left += i.w + 4;
            return out;
        })
        .join("");
}

const outcomeBadge = (o, pause) => (o ? { text: o.ok ? (o.reason || "ok") : o.reason, cls: `res ${pause ? "pause" : o.ok ? "ok" : "ko"}` } : null);

// Plain words for screen readers: "Passo 7: Demo Agent → Gateway Aurora Outdoor: …, esito …".
function ariaOf(b, n) {
    return `${n ? `Passo ${n}: ` : ""}${label(b)}: ${b.text.replace(/[.…]+$/, "")}${b.badge && b.kind === "request" ? `, con ${b.badge}` : ""}${b.outcome ? `, esito ${b.outcome.reason || "ok"}` : ""}. Invio per i dettagli`;
}

// A group: one row across the columns it touches, with how many calls and how many refusals.
function groupRow(r, n) {
    const top = 6 + n * ROW;
    const beats = r.indexes.map((i) => player.queue[i]);
    const xs = beats.flatMap((b) => [xOf(b.from), xOf(b.to)]);
    const x1 = Math.min(...xs);
    const x2 = Math.max(...xs);
    const calls = new Set(beats.map((b) => b.ref.data)).size;
    const ko = beats.filter((b) => b.outcome && !b.outcome.ok).length;
    const name = script.groups?.[r.group] ?? r.group;
    const open = openRows.has(r.key);
    const text = `${name} · ${calls} ${calls === 1 ? "chiamata" : "chiamate"} ${open ? "▾" : "▸"}`;
    const g = svgEl("g", { class: `msg grouprow${ko ? " ko" : ""}`, "data-row": r.key, tabindex: "0", role: "button", "aria-expanded": String(open), "aria-label": `${name}: ${calls} chiamate${ko ? `, ${ko} rifiutate` : ""}. Invio per ${open ? "chiudere" : "vedere i passi"}` });
    const w = Math.max(x2 - x1, text.length * 6.6 + 24);
    const left = Math.min(Math.max(GUTTER + 2, (x1 + x2) / 2 - w / 2), width - 4 - w);
    g.innerHTML = `<rect class="hit" x="0" y="${top}" width="${width}" height="${ROW - 2}"/><rect class="group-bar" x="${left}" y="${top + 9}" width="${w}" height="26" rx="13"/><text class="lbl group-lbl" x="${left + w / 2}" y="${top + 26}" text-anchor="middle">${esc(text)}</text>${ko ? badges(left + w + 6, top + 22, [{ text: `${ko} rifiuti`, cls: "res ko" }], "after") : ""}`;
    return g;
}

// One row: label above the arrow, credential and outcome badges under it, near the arrowhead; or
// a note on one column (a system records a decision); or the separator that opens Marta's turn.
// Solid violet = Poppy, across the shop's border; dashed slate = internal service call; dotted
// orange = chat with Marta; a reply is thinner and points back.
function row(index, n, animate) {
    const b = player.queue[index];
    const top = 6 + n * ROW;
    const pause = b.chatType === "consent" || b.chatType === "confirm";
    const g = svgEl("g", { class: `msg${animate && !reducedMotion.matches ? " new" : ""}${pause ? " pause" : ""}${b.group ? " in-group" : ""}`, "data-beat": String(index), tabindex: "0", role: "button" });
    if (isSeparator(b)) {
        const time = new Date(b.t).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
        const other = b.ref.data.client && b.ref.data.client !== window.panelClient ? " · da un altro pannello" : "";
        g.classList.add("turn");
        g.setAttribute("aria-label", `Nuovo turno alle ${time}${other}: Marta scrive «${b.text}»`);
        g.innerHTML = `<rect class="hit" x="0" y="${top}" width="${width}" height="${ROW - 2}"/><line class="turn-line" x1="${GUTTER}" y1="${top + 22}" x2="${width - 8}" y2="${top + 22}"/><text class="turn-text" x="${GUTTER + 8}" y="${top + 26}">${esc(time)} · Marta: «${esc(clipTo(b.text, 70))}»${esc(other)}</text>`;
        return g;
    }
    const num = steps.get(index);
    g.setAttribute("aria-label", ariaOf(b, num));
    const ch = b.channel ?? "none";
    g.classList.add(b.kind, `ch-${ch}`, b.outcome ? (b.outcome.ok ? "ok" : "ko") : "x");
    const x1 = xOf(b.from);
    const x2 = xOf(b.to);
    const y = top + 22;
    const hit = `<rect class="hit" x="0" y="${top}" width="${width}" height="${ROW - 2}"/><text class="num" x="${GUTTER - 6}" y="${y + 4}" text-anchor="end">${num ?? ""}</text>`;
    const text = clipTo(b.text, LABEL_MAX);
    const title = `<title>${esc(label(b))}: ${esc(b.text)}</title>`;
    const tw = text.length * 6.6; // 13 px text
    if (b.kind === "thought" || x1 === x2) {
        const w = tw + 16;
        const left = Math.min(Math.max(GUTTER + 2, x1 - w / 2), width - 2 - w);
        g.innerHTML = `${title}${hit}<rect class="note" x="${left}" y="${top + 4}" width="${w}" height="22" rx="5"/><text class="lbl" x="${left + w / 2}" y="${top + 19}" text-anchor="middle">${esc(text)}</text>${badges(x1, top + 35, [outcomeBadge(b.outcome, false)], "after")}`;
        return g;
    }
    const dir = x2 >= x1 ? 1 : -1;
    const len = Math.abs(x2 - x1) - 2;
    const tx = Math.min(Math.max((x1 + x2) / 2, GUTTER + 8 + tw / 2), width - 8 - tw / 2);
    const draw = animate && !reducedMotion.matches ? ` style="stroke-dasharray:${len};stroke-dashoffset:${len};animation:sq-draw ${Math.max(60, Math.round(timing.travel(b) / player.speed))}ms linear forwards"` : "";
    const under = badges(x2 - dir * 8, y + 13, [b.kind === "request" && b.badge ? { text: b.badge, cls: `cred ch-${ch}` } : null, outcomeBadge(b.outcome, pause)], dir > 0 ? "before" : "after");
    g.innerHTML = `${title}${hit}<text class="lbl" x="${tx}" y="${y - 6}" text-anchor="middle">${esc(text)}</text>
<line class="arrow ${b.kind} ch-${ch}" x1="${x1}" y1="${y}" x2="${x2 - dir * 2}" y2="${y}" marker-end="url(#sq-ah)"${draw}/>${under}`;
    return g;
}

// Current, selected and related rows.
function paint() {
    for (const n of document.querySelectorAll("#sq-body .msg[data-beat]")) {
        const i = Number(n.dataset.beat);
        n.classList.toggle("current", player.current !== null && i === player.i);
        n.classList.toggle("sel", i === selected);
        n.classList.toggle("rel", related.has(i) && i !== selected);
    }
}

// ---- playback ------------------------------------------------------------------------------

function atBottom() {
    const box = $("#sq-scroll");
    return box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
}

// A beat starts: add it, redraw only what changed, follow the last row.
function startBeat(b, index, animate = true) {
    if (!shown.includes(index)) {
        shown.push(index);
        if (!isSeparator(b)) steps.set(index, steps.size + 1);
        if (!isSeparator(b)) {
            seen.add(b.from);
            seen.add(b.to);
        }
        const colsBefore = columns.map((c) => c.id).join();
        const rowsBefore = rows.length;
        const lastBefore = rows.at(-1);
        layout();
        const last = rows.at(-1);
        const sameCols = colsBefore === columns.map((c) => c.id).join();
        if (sameCols && last?.type === "beat" && last.index === index && rows.length === rowsBefore + 1) {
            // The common case: one new row at the bottom.
            const svg = $("#sq-body");
            const h = bodyHeight();
            size(svg, width, h);
            svg.querySelectorAll(".lane, .border-band").forEach((l) => l.setAttribute(l.tagName === "line" ? "y2" : "height", String(h)));
            svg.append(row(index, rows.length - 1, animate));
            $("#sq-empty").hidden = true;
        } else if (sameCols && last?.type === "group" && lastBefore?.key === last.key && rows.length === rowsBefore) {
            // A closed group row grows: redraw just that row.
            $(`#sq-body [data-row="${CSS.escape(last.key)}"]`)?.replaceWith(groupRow(last, rows.length - 1));
        } else redraw();
        if (follow) $("#sq-scroll").scrollTop = $("#sq-scroll").scrollHeight;
        else $("#sq-new").hidden = false;
    }
    paint();
    tell("timeline:beat", { index, beat: b, label: label(b) });
}

function handle(events, animate = true) {
    for (const ev of events) {
        if (ev.type === "start") startBeat(ev.beat, ev.index, animate);
        else if (ev.type === "end") {
            if (ev.beat.final) hurry = false;
            paint();
        } else if (ev.type === "paused") renderControls();
    }
}

function tick(now) {
    const dt = Math.min(MAX_FRAME_MS, player.last ? now - player.last : 0);
    player.last = now;
    if (!document.hidden) {
        // More than one whole turn behind (another panel wrote, a long scenario): catch up.
        const target = player.playing ? catchUpTarget(player, player.queue) : null;
        if (target !== null) handle(skipPlayer(player, player.queue, target), false);
        handle(advancePlayer(player, player.queue, dt, timing));
    }
    requestAnimationFrame(tick);
}

function renderControls() {
    const btn = $("#sq-play");
    btn.classList.toggle("paused", !player.playing);
    btn.setAttribute("aria-label", player.playing ? "Pausa" : "Riprendi");
    btn.title = btn.getAttribute("aria-label");
    btn.setAttribute("aria-pressed", String(!player.playing));
    // Paused, the play button is the way on: it becomes the primary action, with one blink.
    btn.classList.toggle("attention", !player.playing);
    tell("timeline:state", progress(player, player.queue));
}

// Draws what is left at once, so the chat can show its answer.
function skipToEnd() {
    handle(skipPlayer(player, player.queue), false);
}

function toast(text) {
    const t = $("#sq-toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), 2500);
}

function rewind() {
    shown.length = 0;
    steps.clear();
    seen.clear();
    openRows.clear();
    selected = null;
    related = new Set();
    player.i = 0;
    player.current = null;
    player.playing = true;
    follow = true;
    hurry = false;
    $("#sq-new").hidden = true;
    redraw();
    renderControls();
}

// A new chat or scenario run (or "Ricomincia"): empty diagram, new timeline.
function newAct(id) {
    timeline = createTimeline(seq);
    player.queue = timeline.queue;
    rewind();
    act = id === "*" || id === "CHAT" ? "" : `${id} · ${titles.get(id) ?? ""}`;
    $("#sq-act").textContent = act;
    tell("timeline:act", { id });
}

function add(kind, value) {
    timeline.setPlayed(player.i + (player.current ? 1 : 0)); // rows already drawn never move
    if (kind === "call") timeline.addCall(value);
    else if (kind === "chat") timeline.addChat(value);
    else timeline.addAudit(value);
}

function toggleGroup(group) {
    if (expanded.has(group)) expanded.delete(group);
    else expanded.add(group);
    redraw();
}

function toggleRow(key) {
    if (openRows.has(key)) openRows.delete(key);
    else openRows.add(key);
    redraw();
}

// ---- wiring --------------------------------------------------------------------------------

function legend() {
    const kinds = Object.entries(script.kinds).map(([k, v]) => `<li class="k-${k}"><i class="sh-${k}"></i><span><b>${esc(v.label)}</b> ${esc(v.hint)}</span></li>`);
    const line = (cls, text) => `<li><svg width="34" height="10" aria-hidden="true"><line class="arrow ${cls}" x1="1" y1="5" x2="33" y2="5"/></svg><span>${esc(text)}</span></li>`;
    const arrows = ["poppy", "service", "chat"].map((ch) => line(`request ch-${ch}`, script.channels[ch]));
    $("#sq-legend").innerHTML = `<ul>${kinds.join("")}</ul><ul>${arrows.join("")}${line("reply ch-poppy", "risposta: più sottile, verso chi ha chiesto")}</ul>
<ul><li><span class="pill-demo cred">credenziale</span><span class="pill-demo ok">esito ok</span><span class="pill-demo ko">rifiuto</span><span class="pill-demo pause">pausa</span></li><li><span class="band-demo"></span><span>confine del negozio: gateway e login</span></li>${script.groupRows ? `<li><span class="pill-demo cred">${esc(script.groups.discovery)} · 5 chiamate ▸</span><span>passi raggruppati: Invio per aprirli</span></li>` : ""}</ul>`;
}

async function init() {
    script = await (await fetch("sequence-script.json")).json();
    seq = createSequence(script);
    timeline = createTimeline(seq);
    player.queue = timeline.queue;
    redraw();
    legend();
    try {
        for (const s of await (await fetch("/api/scenarios")).json()) titles.set(s.id, s.title);
    } catch {
        // titles are cosmetic
    }

    document.addEventListener("panel:stream", (ev) => {
        const item = ev.detail;
        if (item.kind === "scenario" && (item.status === "running" || item.status === "reset")) newAct(item.id);
        else if (item.kind === "scenario") $("#sq-act").textContent = act ? `${act} · ${item.status === "ok" ? "concluso" : "fallito"}` : "";
        else if (item.kind === "call") add("call", item.call);
        else if (item.kind === "audit") add("audit", item.event);
        else if (item.kind === "chat") add("chat", item);
    });
    $("#sq-play").addEventListener("click", () => {
        player.playing = !player.playing;
        player.step = false;
        renderControls();
    });
    $("#sq-step").addEventListener("click", () => {
        player.playing = false;
        player.step = true;
        if (player.current) player.elapsed = timing.travel(player.current); // finish the arrow in flight quickly
        renderControls();
    });
    $("#sq-rewind").addEventListener("click", rewind);
    $("#sq-skip").addEventListener("click", skipToEnd);
    $("#sq-speed").addEventListener("change", (e) => (player.speed = Number(e.target.value) || 1));
    const onRow = (e) => {
        const grp = e.target.closest?.("[data-row]");
        if (grp) return toggleRow(grp.dataset.row);
        const node = e.target.closest?.("[data-beat]");
        if (node) tell("detail:open", { index: Number(node.dataset.beat) });
    };
    const onHead = (e) => {
        const node = e.target.closest?.("[data-group]");
        if (node) toggleGroup(node.dataset.group);
    };
    const keys = (fn) => (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fn(e);
        }
    };
    $("#sq-body").addEventListener("click", onRow);
    $("#sq-body").addEventListener("keydown", keys(onRow));
    $("#sq-head").addEventListener("click", onHead);
    $("#sq-head").addEventListener("keydown", keys(onHead));
    $("#sq-scroll").addEventListener("scroll", () => {
        follow = atBottom();
        if (follow) $("#sq-new").hidden = true;
    });
    $("#sq-new").addEventListener("click", () => {
        $("#sq-scroll").scrollTo({ top: $("#sq-scroll").scrollHeight, behavior: reducedMotion.matches ? "auto" : "smooth" });
        follow = true;
        $("#sq-new").hidden = true;
    });
    // Back on the tab: draw what arrived meanwhile instead of replaying it slowly.
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        const behind = progress(player, player.queue).behind;
        if (behind > 0 && player.playing) {
            skipToEnd();
            toast(`Recuperati ${behind} passi`);
        }
        player.last = 0;
    });
    for (const id of ["#chat-agent", "#chat-brand"]) $(id)?.addEventListener("change", redraw);
    // The diagram's area changes (window, chat card opened or closed): columns follow.
    new ResizeObserver(() => {
        if ($("#sq-scroll").clientWidth !== drawnFor || $("#sq-body").getAttribute("height") < $("#sq-scroll").clientHeight - HEAD) redraw();
    }).observe($("#sq-scroll"));
    // Shared with the chat and the detail: one vocabulary for who is who, and the drawn rows.
    window.sequence = {
        queue: () => player.queue,
        shown: () => [...shown],
        progress: () => progress(player, player.queue),
        skip: skipToEnd,
        hurry: () => (hurry = true),
        addChat: (item) => add("chat", item),
        label,
        nameOf,
        actor: (id) => seq.actor(id),
        actorOfLabel: (l) => seq.actor(seq.characterFor(l)),
        step: (i) => steps.get(i),
        // The detail shows row i: keep it selected (opening its group), light up the rows tied to
        // it, bring it into view.
        select(i, rel = []) {
            selected = i;
            related = new Set(rel);
            const r = rows.find((x) => x.type === "group" && x.indexes.includes(i));
            if (r && !openRows.has(r.key)) {
                openRows.add(r.key);
                redraw();
            } else paint();
            const node = i === null ? null : $(`#sq-body .msg[data-beat="${i}"]`);
            node?.scrollIntoView?.({ block: "nearest" });
            return node;
        },
    };
    renderControls();
    requestAnimationFrame(tick);
}

init();
