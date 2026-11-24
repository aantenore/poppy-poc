import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advancePlayer, beatLabel, createChatPacer, createPlayer, createTheater, createTimeline, insertBeat, interpolate, turnSteps, wrapText, type Beat } from "../../src/panel/theater-core.js";

const script = JSON.parse(readFileSync(new URL("../../src/panel/theater-script.json", import.meta.url), "utf8"));
const theater = createTheater(script);
const T0 = Date.parse("2026-11-23T10:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const GW = "https://aurora-outdoor.localhost";

type Call = Record<string, unknown>;
function call(over: Partial<Call> & { path: string }): Call {
    const { path, ...rest } = over;
    return { seq: 1, at: at(0), actor: "Demo Agent", target: "Gateway Aurora Outdoor", method: "GET", url: `${GW}${path}`, status: 200, durationMs: 5, credentials: {}, ...rest };
}
const session = (jti: string, sid = "sid_1") => ({ sessionJwt: { header: { typ: "poppy-session+jwt" }, claims: { sid, jti, htm: "GET" } } });
const words = (beats: Beat[]) => beats.map((b) => `${b.text} ${b.badge ?? ""} ${b.outcome?.reason ?? ""}`).join(" | ");

describe("theater script", () => {
    it("names real characters, inside the stage, in every alias and rule", () => {
        const ids = new Set(script.cast.map((c: { id: string }) => c.id));
        expect(ids.size).toBe(script.cast.length);
        for (const c of script.cast) {
            expect(c.x).toBeGreaterThan(0);
            expect(c.x).toBeLessThan(script.stage.width);
            expect(c.y + 75).toBeLessThan(script.stage.height); // name and category fit under the icon
            expect(Object.keys(script.kinds)).toContain(c.kind);
            expect([...script.zones.map((z: { id: string }) => z.id), "outside"]).toContain(c.zone);
        }
        for (const a of script.aliases) expect(ids.has(a.id)).toBe(true);
        for (const r of [...script.calls, ...script.audit]) {
            for (const k of ["to", "from", "replyFrom"]) if (r[k]) expect(ids.has(r[k])).toBe(true);
            for (const re of Object.values({ ...r.when, ...r.when?.fields }).filter((v) => typeof v === "string")) expect(() => new RegExp(re as string)).not.toThrow();
        }
    });

    it("maps every actor, target and component the panel sees", () => {
        const labels: Record<string, string> = {
            "Browser di Marta": "marta",
            "Browser del Demo Agent": "demo",
            "Demo Agent": "demo",
            "Agente B": "agentB",
            "Imitatore aurora-outdoor-copia.localhost": "imitator",
            "Gateway Aurora Outdoor": "gwOutdoor",
            "Gateway Aurora Home": "gwHome",
            "gateway-aurora-home": "gwHome",
            "Server di login": "login",
            login: "login",
            "contact-center": "contactCenter",
        };
        for (const [label, id] of Object.entries(labels)) expect(theater.characterFor(label)).toBe(id);
        for (const s of ["catalog", "inventory", "orders", "returns", "payments", "loyalty", "shipping"]) expect(theater.characterFor(s)).toBe(s);
    });
});

describe("who is who", () => {
    it("labels people, AI agents (and whose they are) and systems", () => {
        expect(theater.actor("marta")?.tag).toBe("Persona");
        expect(theater.actor("operator")?.tag).toBe("Persona");
        expect(theater.actor("demo")?.tag).toBe("Agente AI di Marta");
        expect(theater.actor("assistant")?.tag).toBe("Agente AI del negozio");
        for (const id of ["gwOutdoor", "login", "orders", "imitator"]) expect(theater.actor(id)?.tag).toBe("Sistema");
        expect(script.cast.some((c: { name: string }) => /Portiere|Ufficio/.test(c.name))).toBe(false);
    });

    it("tells the Poppy protocol (across the border) from internal service calls and the chat", () => {
        const [req] = theater.beatsForCall(call({ path: "/api/v1/orders", credentials: session("j9") }));
        expect(req.channel).toBe("poppy");
        const [internal] = theater.beatsForAudit({ at: at(1), component: "gateway-aurora-outdoor", target: "orders", action: "GET /orders", outcome: "ok", sid: "s" });
        expect(internal.channel).toBe("service");
        const [chat] = theater.beatsForChat({ at: at(2), turnId: "t", type: "user", agent: "Demo Agent", text: "ciao" });
        expect(chat.channel).toBe("chat");
        const [thought] = theater.beatsForAudit({ at: at(3), component: "gateway-aurora-outdoor", action: "session.rejected", outcome: "denied", detail: "invalid_session: Session JWT replayed" });
        const nameOf = (id: string) => theater.actor(id)?.name;
        const kindOf = (id: string) => theater.actor(id)?.kind;
        expect(beatLabel(thought, nameOf, kindOf)).toBe("Gateway Aurora Outdoor registra"); // a system doesn't "think"
    });
});

describe("calls as beats", () => {
    it("a 401 asks for orders and names the missing permission in plain words", () => {
        const beats = theater.beatsForCall(call({ path: "/api/v1/orders", status: 401, credentials: session("j1"), responseHeaders: { "www-authenticate": 'Bearer scope="orders:read"' }, responseBody: { error: "unauthorized" } }));
        expect(beats.map((b) => [b.kind, b.from, b.to])).toEqual([["request", "demo", "gwOutdoor"], ["reply", "gwOutdoor", "demo"]]);
        expect(beats[0].text).toBe("Posso vedere gli ordini di Marta?");
        expect(beats[0].badge).toBe("pass di sessione");
        expect(beats[1].text).toBe("Prima serve il permesso «vedere gli ordini».");
        expect(beats[1].outcome).toEqual({ ok: false, reason: "serve il permesso «vedere gli ordini»" });
        expect(beats[1].outcomeOn).toBe("gwOutdoor");
    });

    it("joins several scopes and shows the access key badge", () => {
        const beats = theater.beatsForCall(
            call({ path: "/api/v1/orders/1038/returns", method: "POST", status: 403, credentials: { ...session("j2"), accessToken: "presente" }, responseHeaders: { "www-authenticate": 'Bearer error="insufficient_scope", scope="orders:read returns:create"' }, responseBody: { error: "insufficient_scope" } }),
        );
        expect(beats[0].text).toContain("#1038");
        expect(beats[0].badge).toBe("pass + chiave di accesso");
        expect(beats[1].outcome?.reason).toBe("manca il permesso «vedere gli ordini e aprire resi»");
    });

    it("shows only the type of a credential, never a value", () => {
        const jwtLike = "eyJhbGciOiJFUzI1NiJ9.eyJzaWQiOiJzZWNyZXQifQ.c2ln";
        const c = call({ path: "/token", target: "Server di login", method: "POST", credentials: { clientAssertion: "presente" }, requestBody: { grant_type: "authorization_code", code: "[redatto]", client_assertion: jwtLike }, responseBody: { access_token: jwtLike, scope: "orders:read" } });
        const text = words(theater.beatsForCall(c));
        expect(text).toContain("firma dell'assistente");
        expect(text).toContain("vedere gli ordini");
        expect(text).not.toContain("eyJ");
        expect(text).not.toContain("redatto");
    });

    it("leaves technical noise out and lets the human operator speak", () => {
        expect(theater.beatsForCall(call({ path: "/mcp", method: "POST", status: 202, requestBody: { method: "notifications/initialized" } }))).toEqual([]);
        expect(theater.beatsForCall(call({ path: "/auth", actor: "Browser di Marta", target: "Server di login", status: 303 }))).toEqual([]);
        const events = { conversation_id: "c", events: [{ type: "message", message: { role: "company", author: { type: "human", name: "Giulia" }, text: "Ciao, sono Giulia." } }] };
        const beats = theater.beatsForCall(call({ path: "/poppy/conversations/c/events", responseBody: events }));
        expect(beats[0].to).toBe("assistant");
        expect(beats[1].from).toBe("operator");
        expect(beats[1].text).toBe("«Ciao, sono Giulia.»");
    });

    it("unmasks an imitator even though it answered 200", () => {
        const beats = theater.beatsForCall(call({ path: "/.well-known/poppy.json", target: "Imitatore aurora-outdoor-copia.localhost" }));
        expect(beats[1].outcome).toEqual({ ok: false, reason: "dominio diverso: smascherato" });
    });
});

describe("audit events as beats", () => {
    const base = { at: at(10), component: "gateway-aurora-outdoor", sid: "sid_1", requestId: "j1" };

    it("shows the doorkeeper calling a department, and a timeout as a refusal", () => {
        const beats = theater.beatsForAudit({ ...base, target: "payments", action: "POST /refunds", outcome: "error", detail: "timeout" });
        expect(beats.map((b) => [b.from, b.to])).toEqual([["gwOutdoor", "payments"], ["payments", "gwOutdoor"]]);
        expect(beats[0].badge).toBe("contesto firmato da Aurora");
        expect(beats[1].outcome).toEqual({ ok: false, reason: "nessuna risposta in tempo" });
    });

    it("turns a rejected Session JWT into a thought with a short reason", () => {
        const [b] = theater.beatsForAudit({ ...base, action: "session.rejected", outcome: "denied", detail: "invalid_session: Session JWT replayed" });
        expect(b.kind).toBe("thought");
        expect(b.outcome).toEqual({ ok: false, reason: "pass già usato" });
    });

    it("ignores what a department records about itself and bookkeeping events", () => {
        expect(theater.beatsForAudit({ at: at(1), component: "orders", action: "GET /orders", outcome: "ok" })).toEqual([]);
        expect(theater.beatsForAudit({ ...base, action: "session.verified", outcome: "ok" })).toEqual([]);
    });
});

describe("timeline", () => {
    const orders = (jti: string, start: number, dur: number) => call({ path: "/api/v1/orders", at: at(start), durationMs: dur, credentials: session(jti) });
    const internal = (jti: string, ms: number) => ({ at: at(ms), component: "gateway-aurora-outdoor", target: "orders", action: "GET /orders", outcome: "ok", sid: "sid_1", requestId: jti });
    const order = (tl: { queue: Beat[] }) => tl.queue.map((b) => `${b.from}>${b.to}`);

    it("keeps a department's work between the request and the reply, even when its clock runs ahead", () => {
        const tl = createTimeline(theater);
        tl.addAudit(internal("j1", 9)); // reaches the panel first, timestamped after the call ended
        tl.addCall(orders("j1", 0, 5));
        tl.addCall(orders("j2", 6, 5));
        expect(order(tl)).toEqual(["demo>gwOutdoor", "gwOutdoor>orders", "orders>gwOutdoor", "gwOutdoor>demo", "demo>gwOutdoor", "gwOutdoor>demo"]);
    });

    it("ties a replayed Session JWT's rejection to the replay, not to the original", () => {
        const tl = createTimeline(theater);
        tl.addCall(call({ path: "/api/v1/products", at: at(0), durationMs: 2, credentials: session("same") }));
        tl.addAudit({ at: at(51), component: "gateway-aurora-outdoor", action: "session.rejected", outcome: "denied", requestId: "same", detail: "invalid_session: Session JWT replayed" });
        tl.addCall(call({ path: "/api/v1/products", at: at(50), durationMs: 2, status: 400, credentials: session("same"), responseBody: { error: "invalid_session" } }));
        expect(tl.queue.map((b) => b.kind)).toEqual(["request", "reply", "request", "thought", "reply"]);
    });

    it("never moves beats already on stage, and keeps an administrator's decision on its own", () => {
        const tl = createTimeline(theater);
        tl.addCall(orders("j1", 0, 5));
        tl.setPlayed(2);
        const before = tl.queue.slice();
        tl.addAudit(internal("j1", 3));
        expect(tl.queue.slice(0, 2)).toEqual(before);
        const [block] = tl.addAudit({ at: at(4), component: "login", action: "admin.block", outcome: "ok" });
        expect(block.standalone).toBe(true);
    });
});

describe("chat turns on the shared timeline", () => {
    const line = (type: string, ms: number, extra: Record<string, unknown> = {}) => ({ at: at(ms), turnId: "t1", type, agent: "Demo Agent", text: "testo", ...extra });

    it("Marta's line and the final line, with no credential", () => {
        const [u] = theater.beatsForChat({ ...line("user", 0), agent: "Agente B" });
        expect([u.from, u.to, u.badge, u.final]).toEqual(["marta", "agentB", "chat privata", false]);
        const [r] = theater.beatsForChat(line("reply", 9));
        expect([r.from, r.to, r.final, r.turnId]).toEqual(["demo", "marta", true, "t1"]);
    });

    it("mirrors the pauses: the Ufficio login hands Marta the consent card, the assistant asks to confirm", () => {
        const [c] = theater.beatsForChat(line("consent", 5, { scopes: ["orders:read", "returns:create"] }));
        expect([c.from, c.to, c.chatType]).toEqual(["login", "marta", "consent"]);
        expect(c.text).toContain("vedere gli ordini e aprire resi");
        expect(c.outcome?.reason).toBe("scheda di consenso");
        const [k] = theater.beatsForChat(line("confirm", 6, { text: "Rendere «Giacca»" }));
        expect([k.from, k.to, k.text]).toEqual(["demo", "marta", "Prima di agire ti chiedo conferma: Rendere «Giacca»"]);
    });

    it("a stopped turn ends with a red 'Agente fermato' line on the assistant", () => {
        const [s] = theater.beatsForChat(line("stopped", 7, { text: "troppi errori di fila." }));
        expect([s.from, s.to, s.final, s.text]).toEqual(["demo", "marta", true, "Agente fermato: troppi errori di fila."]);
        expect([s.outcome?.ok, s.outcomeOn]).toEqual([false, "demo"]);
    });

    it("a turn's steps are the protocol beats between Marta's line and the final line", () => {
        const tl = createTimeline(theater);
        tl.addChat(line("user", 0));
        tl.addCall(call({ path: "/api/v1/orders", at: at(1), durationMs: 2, status: 401, credentials: session("j1"), responseHeaders: { "www-authenticate": 'Bearer scope="orders:read"' }, responseBody: { error: "unauthorized" } }));
        tl.addChat(line("consent", 5, { scopes: ["orders:read"] }));
        const steps = turnSteps(tl.queue, "t1");
        expect(steps.map((b) => b.kind)).toEqual(["request", "reply"]);
        expect(steps[1].outcome?.ok).toBe(false);
        // Chat and Theater print the same label.
        expect(beatLabel(steps[0], (id) => script.cast.find((c: { id: string }) => c.id === id)?.name)).toBe("Demo Agent → Gateway Aurora Outdoor");
    });
});

describe("pace", () => {
    const timing = { travel: () => 100, hold: () => 200 };
    const q = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i, kind: "request", from: "demo", to: "gwOutdoor", text: `b${i}`, ref: { kind: "call", data: {} } })) as Beat[];
    const types = (evs: { type: string }[]) => evs.map((e) => e.type);

    it("starts, delivers and ends each beat in order, at the chosen speed", () => {
        const p = createPlayer();
        const queue = q(2);
        expect(types(advancePlayer(p, queue, 0, timing))).toEqual(["start"]);
        expect(types(advancePlayer(p, queue, 100, timing))).toEqual(["arrive"]);
        expect(types(advancePlayer(p, queue, 200, timing))).toEqual(["end"]);
        p.speed = 3;
        expect(types(advancePlayer(p, queue, 100, timing))).toEqual(["start", "arrive", "end"]); // 100 ms × 3 = the whole beat
        expect(p.i).toBe(2);
    });

    it("pause stops time; step plays one beat and pauses again", () => {
        const p = createPlayer();
        const queue = q(3);
        p.playing = false;
        expect(advancePlayer(p, queue, 1000, timing)).toEqual([]);
        p.step = true;
        const evs = [...advancePlayer(p, queue, 50, timing), ...advancePlayer(p, queue, 1000, timing)];
        expect(types(evs)).toEqual(["start", "arrive", "end", "paused"]);
        expect([p.i, p.playing, p.step]).toEqual([1, false, false]);
        expect(advancePlayer(p, queue, 1000, timing)).toEqual([]);
    });
});

describe("chat pacer", () => {
    const step = { t: 0, kind: "request", from: "demo", to: "gwOutdoor", text: "x", ref: { kind: "call", data: {} } } as Beat;
    const fin = { t: 9, kind: "request", from: "demo", to: "marta", text: "ok", turnId: "t1", final: true, ref: { kind: "chat", data: {} } } as Beat;

    it("waits for the Theater: steps when their beat starts, the answer with the final beat", () => {
        const p = createChatPacer();
        expect(p.onReply("t1", { reply: "ok" })).toEqual([]); // backend done, stage not yet
        expect(p.onBeatStart(step, 3)).toEqual([{ type: "step", beat: step, index: 3 }]);
        expect(p.onBeatStart(fin, 4)).toEqual([{ type: "final", turnId: "t1", reply: { reply: "ok" } }]);
        expect(p.onBeatStart(fin, 4)).toEqual([]); // a rewind replays the beat, not the answer
    });

    it("handles the final beat starting before the HTTP reply arrives", () => {
        const p = createChatPacer();
        expect(p.onBeatStart(fin, 4)).toEqual([]);
        expect(p.onReply("t1", { pause: { kind: "consent" } })).toEqual([{ type: "final", turnId: "t1", reply: { pause: { kind: "consent" } } }]);
    });

    it("instant mode shows the answer at once and releases what was waiting", () => {
        const p = createChatPacer();
        p.onReply("t1", { reply: "a" });
        expect(p.setInstant(true)).toEqual([{ type: "final", turnId: "t1", reply: { reply: "a" } }]);
        expect(p.onReply("t2", { reply: "b" })).toEqual([{ type: "final", turnId: "t2", reply: { reply: "b" } }]);
        expect(p.onBeatStart(step, 1)).toEqual([]);
    });

    it("flushes an answer whose final line never reached the Theater", () => {
        const p = createChatPacer();
        p.onReply("t1", { reply: "a" });
        expect(p.waiting("t1")).toBe(true);
        expect(p.flush("t1")).toHaveLength(1);
        expect(p.flush("t1")).toEqual([]);
    });
});

describe("helpers", () => {
    it("interpolates, wraps and inserts in time order", () => {
        expect(interpolate("Ciao {name}{missing}", { name: "Marta" })).toBe("Ciao Marta");
        expect(wrapText("uno due tre quattro", 8)).toEqual(["uno due", "tre", "quattro"]);
        expect(wrapText("supercalifragilistico", 10)).toEqual(["supercalif", "ragilistic", "o"]);
        const q = [{ t: 1 }, { t: 3 }] as Beat[];
        insertBeat(q, { t: 2 } as Beat);
        insertBeat(q, { t: 0 } as Beat, 2); // never before index 2
        expect(q.map((b) => b.t)).toEqual([1, 2, 0, 3]);
    });
});
