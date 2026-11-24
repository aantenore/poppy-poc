// Panel shell: the live stream every view follows (sequence diagram, chat, detail), the guided
// scenarios in the settings menu, and the "working" indicator in the top bar. Plain browser
// JavaScript; data comes from the agents' control API.
"use strict";

(() => {
    const $ = (s) => document.querySelector(s);
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const state = { scenarios: [], running: null, busy: 0 };

    // Anything working (a chat turn, a scenario): a thin bar under the top bar.
    window.panel = {
        busy(on) {
            state.busy = Math.max(0, state.busy + (on ? 1 : -1));
            document.body.classList.toggle("working", state.busy > 0);
        },
    };

    function renderScenarios() {
        const label = { todo: "", running: "in corso", ok: "ok", failed: "fallito" };
        $("#scenarios").innerHTML = state.scenarios
            .map((s) => {
                const st = state.running === s.id ? "running" : (s.last ?? "todo");
                return `<li><button type="button" data-run="${esc(s.id)}" ${state.running ? "disabled" : ""} title="${esc(s.summary)}"><b>${esc(s.id)}</b> ${esc(s.title)}</button><span class="chip ${st}">${label[st]}</span></li>`;
            })
            .join("");
    }

    // A scenario starts from clean data and plays in the same diagram.
    async function run(id) {
        state.running = id;
        renderScenarios();
        $("#settings").hidePopover?.();
        window.panel.busy(true);
        try {
            const res = await (await fetch(`/api/scenarios/${id}/run`, { method: "POST" })).json();
            const sc = state.scenarios.find((s) => s.id === id);
            if (sc) sc.last = res.status;
        } finally {
            state.running = null;
            window.panel.busy(false);
            renderScenarios();
        }
    }

    function connect() {
        const es = new EventSource("/api/stream");
        es.onmessage = (m) => {
            const item = JSON.parse(m.data);
            document.dispatchEvent(new CustomEvent("panel:stream", { detail: item }));
            if (item.kind === "scenario" && item.status === "reset") {
                for (const s of state.scenarios) s.last = undefined;
                renderScenarios();
            }
        };
    }

    document.addEventListener("click", (ev) => {
        const btn = ev.target.closest?.("[data-run]");
        if (btn) run(btn.dataset.run);
    });

    (async () => {
        state.scenarios = await (await fetch("/api/scenarios")).json();
        renderScenarios();
        connect();
    })();
})();
