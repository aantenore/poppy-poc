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

    const es = new EventSource("/api/stream");
    es.onmessage = (m) => document.dispatchEvent(new CustomEvent("panel:stream", { detail: JSON.parse(m.data) }));
})();
