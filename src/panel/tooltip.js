// Tooltips for the protocol's vocabulary: any element with data-tip="term:<field>", "badge:<key>",
// "phase:<id>" or "actor:<id>" explains itself on hover or keyboard focus, from glossary.json (no
// text lives here). One tooltip at a time, in the top layer (above the detail dialog too), with no
// pointer events, so it never blocks a click; Escape closes it first, then the dialog.
import { glossaryEntry } from "./detail-core.js";

let glossary = null;
let tip = null;
let anchor = null;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function render(entry) {
    const origin = entry.origin ? `<span class="tip-origin o-${esc(entry.origin)}">${esc(glossary.origins?.[entry.origin] ?? entry.origin)}</span>` : "";
    const ref = entry.ref ? `<span class="tip-ref">${esc(entry.ref.label)}</span>` : "";
    return `<span class="tip-head"><code class="tip-name">${esc(entry.title)}</code>${origin}</span><span class="tip-text">${esc(entry.text)}</span>${ref}`;
}

function place(target) {
    const r = target.getBoundingClientRect();
    const gap = 8;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const below = r.bottom + gap + h <= window.innerHeight;
    const top = below ? r.bottom + gap : Math.max(gap, r.top - gap - h);
    const left = Math.min(Math.max(gap, r.left + r.width / 2 - w / 2), window.innerWidth - w - gap);
    tip.style.top = `${Math.round(top)}px`;
    tip.style.left = `${Math.round(left)}px`;
}

function show(target) {
    if (!glossary) return;
    const entry = glossaryEntry(glossary, target.dataset.tip ?? target.dataset.tipFocus, target.dataset.tipTitle);
    if (!entry) return;
    hide();
    tip.innerHTML = render(entry);
    // Shown again so it lands above a dialog opened since the last time.
    if (tip.matches(":popover-open")) tip.hidePopover();
    tip.showPopover();
    place(target);
    anchor = target;
    const ids = (anchor.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    if (!ids.includes(tip.id)) anchor.setAttribute("aria-describedby", [...ids, tip.id].join(" "));
}

function hide() {
    if (anchor) {
        const ids = (anchor.getAttribute("aria-describedby") ?? "").split(" ").filter((id) => id && id !== tip.id);
        if (ids.length) anchor.setAttribute("aria-describedby", ids.join(" "));
        else anchor.removeAttribute("aria-describedby");
        anchor = null;
    }
    if (tip?.matches(":popover-open")) tip.hidePopover();
}

const targetOf = (e) => e.target.closest?.("[data-tip]");

export async function initTooltips() {
    tip = document.createElement("div");
    tip.id = "tip";
    tip.className = "tip";
    tip.setAttribute("role", "tooltip");
    tip.setAttribute("popover", "manual");
    document.body.append(tip);
    try {
        glossary = await (await fetch("glossary.json")).json();
    } catch {
        return; // tooltips are an aid: the panel works without them
    }
    document.addEventListener("mouseover", (e) => {
        const t = targetOf(e);
        if (t && t !== anchor) show(t);
        else if (!t && anchor && !anchor.contains(document.activeElement)) hide();
    });
    document.addEventListener("focusin", (e) => {
        const t = e.target.closest?.("[data-tip], [data-tip-focus]");
        if (t) show(t);
        else hide();
    });
    document.addEventListener("focusout", (e) => {
        if (e.target === anchor) hide();
    });
    // Capture: the tooltip closes before Escape reaches the detail dialog.
    document.addEventListener(
        "keydown",
        (e) => {
            if (e.key !== "Escape" || !anchor) return;
            e.preventDefault();
            e.stopPropagation();
            hide();
        },
        true,
    );
    // Scrolling moves a focused field's tooltip along (Tab scrolls the field into view); a hovered one closes.
    window.addEventListener(
        "scroll",
        () => {
            if (anchor && anchor === document.activeElement) place(anchor);
            else hide();
        },
        true,
    );
    window.addEventListener("resize", hide);
}

initTooltips();
