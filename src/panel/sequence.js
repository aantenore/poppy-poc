// Sequence diagram, the whole screen: one column per participant (Marta, her AI agent, the
// gateway, the login, Aurora's assistant, the operator, the internal services as one column that a
// click expands) and one row per interaction, added as the chat works. A band opens each phase of
// the flow; the header shows the phase on screen. Two views (menu ⚙): compact (a call is one row,
// discovery and the gateway's internal calls fold into rows that open on click) and full (one row
// per beat).
// Phrases come from sequence-script.json through sequence-core.js; this file draws and keeps the
// clock (pause, step, speed) that the chat follows too. Header and body share one coordinate
// system, 1 unit = 1 px, so every lifeline sits under its column name.
import { ICONS } from "./cast-icons.js";
import { advancePlayer, beatLabel, catchUpTarget, createPlayer, createSequence, createTimeline, currentPhase, displayColumn, interpolate, isStepRow, layoutRows, numberRows, paceFor, progress, skipPlayer, turnLength, visibleColumns } from "./sequence-core.js";

const NS = "http://www.w3.org/2000/svg";
const $ = (s) => document.querySelector(s);
const ROW = 44;
const BAND = 30; // a phase band is lower than a row
const HEAD = 64;
const VIEW_KEY = "poppy.view"; // this window only (each window has its own run); storage may be unavailable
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
let steps = new Map(); // beat index → step number (separators have none), from the rows
let tops = []; // y of each row
let bottom = 0; // y below the last row
let sigs = []; // what each drawn row shows, to redraw only the rows that changed
let view = "full";
const seen = new Set(); // characters that took part in the drawn rows
const expanded = new Set(); // column groups shown one column per member
const openRows = new Set(); // group rows shown one row per beat
let rows = [];
let columns = [];
let width = 800;
let pad = 84;
let selected = null;
let related = new Set();
let follow = true; // scroll with the last row until the user scrolls up
let hurry = false; // the chat's answer is waiting: play the rest faster

const isSeparator = (b) => b.ref.kind === "chat" && b.chatType === "user";
// A beat without a row of its own (folded into a closed group, a call's reply in the compact view)
// only flashes by.
const rowOpts = () => ({ grouped: view === "compact", merge: view === "compact", phases: Boolean(script.phases?.list?.length) });
const ownsRow = (rs, i) => rs.some((r) => (r.type === "beat" || r.type === "call") && r.index === i);
const foldCache = new Map();
function folded(b) {
    const i = player.queue.indexOf(b);
    if (i < 0) return false;
    const key = `${i}:${player.queue.length}:${shown.length}:${view}:${[...openRows].join()}`;
    if (!foldCache.has(key)) {
        if (foldCache.size > 50) foldCache.clear();
        foldCache.set(key, !ownsRow(shown.includes(i) ? rows : layoutRows(player.queue, [...shown, i], openRows, rowOpts()), i));
    }
    return foldCache.get(key);
}
const pace = (b) => paceFor(b, turnLength(player, player.queue), { ...script.pace, hurry }, folded(b));
const timing = {
    travel: (b) => (reducedMotion.matches ? 0 : pace(b).travel),
    hold: (b) => pace(b).hold,
};
const nameOf = (id) => seq.actor(id)?.name;
const kindOf = (id) => seq.actor(id)?.kind;
const label = (b) => beatLabel(b, nameOf, kindOf);

// ---- columns and layout ----------------------------------------------------------------------

// Column groups (the internal services) left out of the compact view while no row on screen
// draws to them: their calls live in the pill of the call that made them. Opening that pill, or
// the full view, brings the column back.
function hiddenGroups() {
    if (view !== "compact") return new Set();
    const out = new Set();
    for (const c of script.columns) {
        if (!c.group || expanded.has(c.group)) continue;
        const members = new Set(c.members);
        const beatsOf = (r) => (r.type === "beat" ? [r.index] : r.type === "group" ? r.indexes : []).map((i) => player.queue[i]);
        if (!rows.some((r) => beatsOf(r).some((b) => b && (members.has(b.from) || members.has(b.to))))) out.add(c.group);
    }
    return out;
}

function layout() {
    rows = layoutRows(player.queue, shown, openRows, rowOpts());
    columns = visibleColumns(script, { seen, expanded, hidden: hiddenGroups() });
    const room = Math.floor($("#sq-scroll").clientWidth || 800);
    pad = room >= 1000 ? 84 : 56; // side margin: the outer names must fit
    width = Math.max(room, GUTTER + 2 * pad + (columns.length - 1) * MIN_COL);
    steps = numberRows(rows, player.queue);
    let y = 6;
    tops = rows.map((r) => {
        const top = y;
        y += r.type === "phase" ? BAND : ROW;
        return top;
    });
    bottom = y;
}
const sig = (r) => `${JSON.stringify(r)}#${steps.get(r.index ?? r.indexes?.[0]) ?? ""}`;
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
        const toggle = group ? { role: "button", "data-group": col.group, "aria-expanded": String(!col.collapsed), "aria-label": `${group.name}: ${col.collapsed ? "show one service per column" : "group the services"}` } : { "aria-label": `${a.title}${a.sub ? ` · ${a.sub}` : ""} · ${a.kindLabel}` };
        // Every participant explains itself (tooltip.js); the collapsed services column as one.
        const tip = { tabindex: "0", "data-tip": `actor:${col.collapsed ? "internal" : col.id}`, "data-tip-title": a.title };
        const g = svgEl("g", { class: `col k-${a.kind}${group ? " group" : ""}`, "data-col": col.id, ...toggle, ...tip });
        const name = col.collapsed ? `${a.title} ▸` : group ? `${a.title} ◂` : a.title;
        g.innerHTML = `${SHAPE[a.kind](x, 18)}
<g class="icon" transform="translate(${x - 7} 11) scale(0.58)">${ICONS[a.icon] ?? ICONS.person}</g>
<text class="name" x="${x}" y="45" text-anchor="middle">${esc(clipTo(name, 22))}</text>
<text class="kind-tag" x="${x}" y="58" text-anchor="middle">${esc(a.kindLabel)}</text>`;
        svg.append(g);
    });
}

// The body is never shorter than the visible area: lifelines run from the header to the bottom.
function bodyHeight() {
    const visible = $("#sq-scroll").clientHeight - HEAD;
    // Room under the last row: the full view keeps its margin; the compact one stays within the screen.
    return Math.max(visible, bottom + (view === "compact" ? 18 : 114));
}

function drawBody() {
    const svg = $("#sq-body");
    const h = bodyHeight();
    size(svg, width, h);
    svg.innerHTML = `<defs><marker id="sq-ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="context-stroke"/></marker></defs>${band(h)}`;
    const lanes = svgEl("g", { class: "lanes" });
    columns.forEach((col, i) => lanes.append(svgEl("line", { class: "lane", x1: colX(i), y1: 0, x2: colX(i), y2: h })));
    svg.append(lanes);
    rows.forEach((r, n) => svg.append(rowNode(r, n, false)));
    sigs = rows.map(sig);
    paint();
    renderPhase();
    $("#sq-empty").hidden = shown.length > 0;
}

// One row of any kind, tagged with its position so a redraw can replace from a row on.
function rowNode(r, n, animate) {
    const node = r.type === "phase" ? phaseRow(r, n, animate) : r.type === "group" ? groupRow(r, n) : r.type === "call" ? row(r.index, n, animate, r) : row(r.index, n, animate, undefined, r.parent);
    node.setAttribute("data-pos", String(n));
    return node;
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
    const items = list.filter(Boolean).map(({ text, cls, tip }) => ({ text, cls, tip, w: text.length * 6.2 + 14 }));
    if (!items.length) return "";
    const total = items.reduce((n, i) => n + i.w + 4, 0) - 4;
    let left = side === "after" ? x : x - total;
    left = Math.min(Math.max(GUTTER + 2, left), width - 4 - total);
    return items
        .map((i) => {
            const out = `<g class="pill ${i.cls}"${i.tip ? ` data-tip="${esc(i.tip)}" data-tip-title="${esc(i.text)}"` : ""}><rect x="${left}" y="${y - 8}" width="${i.w}" height="16" rx="8"/><text x="${left + i.w / 2}" y="${y + 3.5}" text-anchor="middle">${esc(i.text)}</text></g>`;
            left += i.w + 4;
            return out;
        })
        .join("");
}

// The credential behind a badge's words ("session pass" → sessionJwt), for its tooltip.
const credentialTip = (text) => {
    const key = Object.entries(script.credentials ?? {}).find(([, v]) => v === text)?.[0];
    return key ? `badge:${key}` : undefined;
};

const outcomeBadge = (o, pause) => (o ? { text: o.ok ? (o.reason || "ok") : o.reason, cls: `res ${pause ? "pause" : o.ok ? "ok" : "ko"}` } : null);

// Plain words for screen readers: "Step 7: Demo Agent → Gateway Aurora Outdoor: …, outcome …".
function ariaOf(b, n) {
    return `${n ? `Step ${n}: ` : ""}${label(b)}: ${b.text.replace(/[.…]+$/, "")}${b.badge && b.kind === "request" ? `, with ${b.badge}` : ""}${b.outcome ? `, outcome ${b.outcome.reason || "ok"}` : ""}. Enter for details`;
}

// The words of a group row (sequence-script.json "groups"): how many calls or services, and which.
function groupText(group, beats) {
    const g = script.groups?.[group] ?? { one: group, many: group };
    const calls = new Set(beats.filter((b) => b.kind !== "thought").map((b) => b.ref.data)).size;
    const services = [...new Set(beats.filter((b) => b.kind === "request").map((b) => b.to))];
    const count = g.count === "services" ? services.length : calls;
    if (!count) return beats[0]?.text ?? g.name ?? group; // only notes (a new Session): say it
    return interpolate(count === 1 ? g.one : g.many, { count, names: services.map((id) => nameOf(id) ?? id).join(", ") });
}

// A group: one row across the columns it touches, with how many calls and how many refusals.
function groupRow(r, n) {
    const top = tops[n];
    const beats = r.indexes.map((i) => player.queue[i]);
    const xs = beats.flatMap((b) => [xOf(b.from), xOf(b.to)]);
    const x1 = Math.min(...xs);
    const x2 = Math.max(...xs);
    const ko = beats.filter((b) => b.outcome && !b.outcome.ok).length;
    const name = groupText(r.group, beats);
    const open = openRows.has(r.key);
    const num = steps.get(r.indexes[0]);
    const text = `${name} ${open ? "▾" : "▸"}`;
    const g = svgEl("g", { class: `msg grouprow g-${r.group}${ko ? " ko" : ""}`, "data-row": r.key, "data-covers": r.indexes.join(" "), tabindex: "0", role: "button", "aria-expanded": String(open), "aria-label": `${num ? `Step ${num}: ` : ""}${name}${ko ? `, ${ko} refused` : ""}. Enter to ${open ? "close" : "see the steps"}` });
    const w = Math.max(x2 - x1, text.length * 6.6 + 24);
    const left = Math.min(Math.max(GUTTER + 2, (x1 + x2) / 2 - w / 2), width - 4 - w);
    g.innerHTML = `<rect class="hit" x="0" y="${top}" width="${width}" height="${ROW - 2}"/><text class="num" x="${GUTTER - 6}" y="${top + 26}" text-anchor="end">${num ?? ""}</text><rect class="group-bar" x="${left}" y="${top + 9}" width="${w}" height="26" rx="13"/><text class="lbl group-lbl" x="${left + w / 2}" y="${top + 26}" text-anchor="middle">${esc(text)}</text>${ko ? badges(left + w + 6, top + 22, [{ text: `${ko} refused`, cls: "res ko" }], "after") : ""}`;
    return g;
}

// The band that opens a phase of the flow: number, title and one line on what happens in it.
function phaseRow(r, n, animate) {
    const list = script.phases?.list ?? [];
    const at = list.findIndex((p) => p.id === r.phase);
    const ph = list[at] ?? { title: r.phase, hint: "" };
    const top = tops[n];
    const mid = top + BAND / 2;
    const g = svgEl("g", { class: `phase-row${animate && !reducedMotion.matches ? " new" : ""}`, role: "heading", "aria-level": "3", "aria-label": `Phase ${at + 1}: ${ph.title}. ${ph.hint ?? ""}`, tabindex: "0", "data-tip": `phase:${r.phase}`, "data-tip-title": ph.title });
    g.innerHTML = `<rect class="phase-band" x="${GUTTER}" y="${top + 3}" width="${width - GUTTER - 8}" height="${BAND - 6}" rx="6"/><circle class="phase-n" cx="${GUTTER + 16}" cy="${mid}" r="9"/><text class="phase-n-t" x="${GUTTER + 16}" y="${mid + 4}" text-anchor="middle">${at + 1}</text><text class="phase-t" x="${GUTTER + 32}" y="${mid + 4}"><tspan class="phase-title">${esc(ph.title)}</tspan><tspan class="phase-hint" dx="10">${esc(ph.hint ?? "")}</tspan></text>`;
    return g;
}

// One row: label above the arrow, credential and outcome badges under it, near the arrowhead; or
// a note on one column (a system records a decision); or the separator that opens Marta's turn.
// Solid violet = Poppy, across the shop's border; dashed slate = internal service call; dotted
// orange = chat with Marta; a reply is thinner and points back.
// Compact view, `call`: the request's row also shows the reply's outcome and, on the gateway's side,
// the internal calls it caused as one pill that opens them.
function row(index, n, animate, call, parent) {
    const b = player.queue[index];
    const top = tops[n];
    const pause = b.chatType === "consent" || b.chatType === "confirm";
    const reply = call?.reply !== undefined ? player.queue[call.reply] : undefined;
    const covers = [index, ...(call?.reply !== undefined ? [call.reply] : [])];
    const g = svgEl("g", { class: `msg${animate && !reducedMotion.matches ? " new" : ""}${pause ? " pause" : ""}${parent ? " in-group" : ""}`, "data-beat": String(index), "data-covers": covers.join(" "), tabindex: "0", role: "button" });
    // Keyboard: a focused row explains its credential, as hovering its badge does.
    const credTip = b.kind === "request" && b.badge ? credentialTip(b.badge) : undefined;
    if (credTip) {
        g.dataset.tipFocus = credTip;
        g.dataset.tipTitle = b.badge;
    }
    if (isSeparator(b)) {
        const time = new Date(b.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
        g.classList.add("turn");
        g.setAttribute("aria-label", `New turn at ${time}: Marta writes "${b.text}"`);
        g.innerHTML = `<rect class="hit" x="0" y="${top}" width="${width}" height="${ROW - 2}"/><line class="turn-line" x1="${GUTTER}" y1="${top + 22}" x2="${width - 8}" y2="${top + 22}"/><text class="turn-text" x="${GUTTER + 8}" y="${top + 26}">${esc(time)} · Marta: “${esc(clipTo(b.text, 70))}”</text>`;
        return g;
    }
    const num = parent ? undefined : steps.get(index);
    const outcome = call ? reply?.outcome : b.outcome;
    const flag = call ? reply?.flag : b.kind === "reply" ? b.flag : undefined;
    g.setAttribute("aria-label", ariaOf(call ? { ...b, outcome } : b, num) + (flag ? `, ${flag}` : ""));
    const ch = b.channel ?? "none";
    g.classList.add(b.kind, `ch-${ch}`, outcome ? (outcome.ok ? "ok" : "ko") : "x");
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
    const under = badges(x2 - dir * 8, y + 13, [b.kind === "request" && b.badge ? { text: b.badge, cls: `cred ch-${ch}`, tip: credentialTip(b.badge) } : null, outcomeBadge(outcome, pause), flag ? { text: flag, cls: "res flag" } : null], dir > 0 ? "before" : "after");
    g.innerHTML = `${title}${hit}<text class="lbl" x="${tx}" y="${y - 6}" text-anchor="middle">${esc(text)}</text>
<line class="arrow ${b.kind} ch-${ch}" x1="${x1}" y1="${y}" x2="${x2 - dir * 2}" y2="${y}" marker-end="url(#sq-ah)"${draw}/>${under}${call?.inner.length ? innerPill(call, x2, y) : ""}`;
    return g;
}

// The internal calls of one request, on its row: a pill from the gateway towards the services.
function innerPill(call, gx, y) {
    const beats = call.inner.map((i) => player.queue[i]);
    const open = openRows.has(call.key);
    const text = `${groupText("internal", beats)} ${open ? "▾" : "▸"}`;
    const ko = beats.some((b) => b.outcome && !b.outcome.ok);
    const w = text.length * 6.2 + 20;
    const left = Math.min(gx + 14, width - 4 - w);
    return `<g class="inner${ko ? " ko" : ""}" data-row="${esc(call.key)}" tabindex="0" role="button" aria-expanded="${open}" aria-label="${esc(text.slice(0, -2))}. Enter to ${open ? "close" : "see the steps"}"><rect class="group-bar" x="${left}" y="${y - 11}" width="${w}" height="22" rx="11"/><text class="group-lbl inner-lbl" x="${left + w / 2}" y="${y + 4}" text-anchor="middle">${esc(text)}</text></g>`;
}

// Current, selected and related rows.
function paint() {
    for (const n of document.querySelectorAll("#sq-body .msg[data-covers]")) {
        const covers = n.getAttribute("data-covers").split(" ").map(Number);
        const sel = covers.includes(selected);
        n.classList.toggle("current", player.current !== null && covers.includes(player.i));
        n.classList.toggle("sel", sel);
        n.classList.toggle("rel", !sel && covers.some((i) => related.has(i)));
    }
}

// The header's phase indicator follows the rows on screen.
function renderPhase() {
    const now = currentPhase(rows);
    for (const li of document.querySelectorAll("#sq-phases li")) {
        const on = li.dataset.phase === now;
        li.classList.toggle("on", on);
        if (on) li.setAttribute("aria-current", "step");
        else li.removeAttribute("aria-current");
    }
}

// Steps drawn and to draw, counted in rows of the view on screen (bands and opened rows excluded).
function rowProgress() {
    const p = progress(player, player.queue);
    const all = layoutRows(player.queue, player.queue.map((_, i) => i), openRows, rowOpts());
    return { ...p, drawn: rows.filter(isStepRow).length, total: all.filter(isStepRow).length };
}

// ---- playback ------------------------------------------------------------------------------

function atBottom() {
    const box = $("#sq-scroll");
    return box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
}

// A beat starts: add it, redraw only the rows that changed, follow the last row.
function startBeat(b, index, animate = true) {
    if (!shown.includes(index)) {
        shown.push(index);
        if (!isSeparator(b)) {
            seen.add(b.from);
            seen.add(b.to);
        }
        patch(index, animate);
        if (follow) $("#sq-scroll").scrollTop = $("#sq-scroll").scrollHeight;
        else $("#sq-new").hidden = false;
    }
    paint();
    renderPhase();
    tell("timeline:beat", { index, beat: b, label: label(b) });
}

// Lays out again and redraws from the first row that differs (usually only the last one or two:
// a new row, a band, a call row that got its reply, a group row that grew).
function patch(index, animate) {
    const colsBefore = columns.map((c) => c.id).join();
    const before = sigs;
    const keysBefore = new Set(rows.map((r) => r.key));
    layout();
    if (colsBefore !== columns.map((c) => c.id).join()) return redraw();
    const after = rows.map(sig);
    let k = 0;
    while (k < before.length && k < after.length && before[k] === after[k]) k++;
    const svg = $("#sq-body");
    for (const node of svg.querySelectorAll("[data-pos]")) if (Number(node.getAttribute("data-pos")) >= k) node.remove();
    const h = bodyHeight();
    size(svg, width, h);
    svg.querySelectorAll(".lane, .border-band").forEach((l) => l.setAttribute(l.tagName === "line" ? "y2" : "height", String(h)));
    for (let n = k; n < rows.length; n++) {
        const r = rows[n];
        const fresh = !keysBefore.has(r.key);
        svg.append(rowNode(r, n, animate && fresh && (r.type === "phase" || r.index === index)));
    }
    sigs = after;
    $("#sq-empty").hidden = shown.length > 0;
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
        // More than one whole turn behind (e.g. back from a hidden tab): catch up.
        const target = player.playing ? catchUpTarget(player, player.queue) : null;
        if (target !== null) handle(skipPlayer(player, player.queue, target), false);
        handle(advancePlayer(player, player.queue, dt, timing));
    }
    requestAnimationFrame(tick);
}

function renderControls() {
    const btn = $("#sq-play");
    btn.classList.toggle("paused", !player.playing);
    btn.setAttribute("aria-label", player.playing ? "Pause" : "Resume");
    btn.title = btn.getAttribute("aria-label");
    btn.setAttribute("aria-pressed", String(!player.playing));
    // Paused, the play button is the way on: it becomes the primary action, with one blink.
    btn.classList.toggle("attention", !player.playing);
    tell("timeline:state", rowProgress());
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
    foldCache.clear();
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

// A new chat (or "Restart"): empty diagram, new timeline.
function newAct() {
    timeline = createTimeline(seq);
    player.queue = timeline.queue;
    rewind();
    tell("timeline:act", {});
}

function add(kind, value) {
    timeline.setPlayed(player.i + (player.current ? 1 : 0)); // rows already drawn never move
    if (kind === "call") timeline.addCall(value);
    else if (kind === "chat") {
        timeline.addChat(value);
        // A reply already drawn got the highlighter's label: draw it again with its badge.
        if (value.flagged && shown.length) redraw();
    } else timeline.addAudit(value);
}

function setView(v) {
    if (!script.views?.options?.[v]) return;
    view = v;
    try {
        sessionStorage.setItem(VIEW_KEY, v);
    } catch {
        // private window or storage off: the view lasts until reload
    }
    openRows.clear();
    redraw();
    renderControls();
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
    $("#sq-legend").innerHTML = `<ul>${kinds.join("")}</ul><ul>${arrows.join("")}${line("reply ch-poppy", "reply: thinner, towards the caller")}</ul>
<ul><li><span class="pill-demo cred">credential</span><span class="pill-demo ok">outcome ok</span><span class="pill-demo ko">refusal</span><span class="pill-demo pause">pause</span></li><li><span class="band-demo"></span><span>store boundary: gateway and login</span></li><li><span class="pill-demo phase">1</span><span>phase band: appears when the flow changes phase</span></li>${script.groups?.discovery ? `<li><span class="pill-demo cred">${esc(interpolate(script.groups.discovery.many, { count: 5 }))} ▸</span><span>compact view: grouped steps, Enter to open them</span></li>` : ""}</ul>`;
}

async function init() {
    script = await (await fetch("sequence-script.json")).json();
    let stored;
    try {
        stored = sessionStorage.getItem(VIEW_KEY);
    } catch {
        stored = null;
    }
    view = script.views?.options?.[stored] ? stored : (script.views?.default ?? "full");
    const sel = $("#sq-view");
    for (const [id, name] of Object.entries(script.views?.options ?? {})) sel.add(new Option(name, id, false, id === view));
    sel.addEventListener("change", () => setView(sel.value));
    $("#sq-phases").innerHTML = (script.phases?.list ?? []).map((p, i) => `<li data-phase="${esc(p.id)}" tabindex="0" data-tip="phase:${esc(p.id)}" data-tip-title="${esc(p.title)}" aria-label="${esc(`Phase ${i + 1}: ${p.title}`)}"><span class="n">${i + 1}</span><span class="t">${esc(p.short ?? p.title)}</span></li>`).join("");
    seq = createSequence(script);
    timeline = createTimeline(seq);
    player.queue = timeline.queue;
    redraw();
    legend();

    document.addEventListener("panel:stream", (ev) => {
        const item = ev.detail;
        if (item.kind === "act") newAct();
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
            toast(`Caught up ${behind} steps`);
        }
        player.last = 0;
    });
    // The diagram's area changes (window, chat card opened or closed): columns follow.
    new ResizeObserver(() => {
        if ($("#sq-scroll").clientWidth !== drawnFor || $("#sq-body").getAttribute("height") < $("#sq-scroll").clientHeight - HEAD) redraw();
    }).observe($("#sq-scroll"));
    // Shared with the chat and the detail: one vocabulary for who is who, and the drawn rows.
    window.sequence = {
        queue: () => player.queue,
        shown: () => [...shown],
        progress: rowProgress,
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
            const r = rows.find((x) => (x.type === "group" && x.indexes.includes(i)) || (x.type === "call" && x.inner.includes(i)));
            if (r && !openRows.has(r.key)) {
                openRows.add(r.key);
                redraw();
            } else paint();
            const node = i === null ? null : ($(`#sq-body .msg[data-beat="${i}"]`) ?? $(`#sq-body .msg[data-covers~="${i}"]`));
            node?.scrollIntoView?.({ block: "nearest" });
            return node;
        },
    };
    renderControls();
    requestAnimationFrame(tick);
}

init();
