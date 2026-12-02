// Panel shell: the live stream every view follows (sequence diagram, chat, detail) and the
// "working" indicator in the top bar. Plain browser JavaScript; data comes from the agents'
// control API.
"use strict";

(() => {
    let busy = 0;

    // Anything working (a chat turn): a thin bar under the top bar.
    window.panel = {
        busy(on) {
            busy = Math.max(0, busy + (on ? 1 : -1));
            document.body.classList.toggle("working", busy > 0);
        },
    };

    // This window's id: its own demo run on the server (chat, Session, diagram). Kept in
    // sessionStorage, so a reload of this tab keeps the run and another window gets its own.
    const KEY = "poppy.panelClient";
    const fresh = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => (b % 36).toString(36)).join("");
    let id;
    try {
        id = sessionStorage.getItem(KEY) || fresh();
        sessionStorage.setItem(KEY, id);
    } catch {
        id = fresh(); // storage unavailable: a run for this page load
    }
    window.panelClient = id;

    const es = new EventSource(`/api/stream?client=${encodeURIComponent(id)}`);
    es.onmessage = (m) => document.dispatchEvent(new CustomEvent("panel:stream", { detail: JSON.parse(m.data) }));
})();
