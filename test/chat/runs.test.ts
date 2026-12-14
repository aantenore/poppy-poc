// One demo run per panel window: separate chat, cart, pauses and diagram events; a restart of one
// window leaves the others as they are; idle runs expire and the number of runs is bounded.
import { describe, expect, it } from "vitest";
import type { Environment } from "../../src/agent/environment.ts";
import { ChatService } from "../../src/agent/chat/service.ts";
import { FakeRuntime } from "../../src/agent/chat/fake-runtime.ts";
import { RunLimitError, RunRegistry, type StreamItem } from "../../src/agent/chat/runs.ts";
import type { Trace } from "../../src/agent/trace.ts";
import { NoopAudit, type AuditEvent } from "../../src/shared/audit.ts";
import { loadConfig } from "../../src/shared/config.ts";

const config = loadConfig();
const env = { userName: "marta" } as unknown as Environment;

// Each new chat gets an in-memory shop and opens its Session with a sid of its own, as the Poppy
// runtime does on its first call.
function registry(limits = config.chat.runs, now = () => Date.now()) {
    let n = 0;
    const runtimes: FakeRuntime[] = [];
    const sids: string[] = [];
    const runs = new RunRegistry({
        limits,
        now,
        create: (emit, onSend) =>
            new ChatService({
                config,
                env,
                audit: new NoopAudit(),
                emit,
                onSend,
                apiKey: undefined,
                runtime: async (trace: Trace) => {
                    const sid = `sid${++n}`;
                    sids.push(sid);
                    trace.sending({ sessionJwt: { compact: "eyJ…", header: {}, claims: { sid, jti: `jti${n}` } } });
                    const rt = new FakeRuntime();
                    runtimes.push(rt);
                    return rt;
                },
            }),
    });
    return { runs, runtimes, sids };
}

const event = (e: Partial<AuditEvent>): AuditEvent => ({ at: new Date().toISOString(), component: "orders", action: "GET /orders", outcome: "ok", ...e });

// Adding to the cart needs Marta signed in with the cart permission: she approves it.
async function add(runs: RunRegistry, id: string, text: string) {
    const r = await runs.chat(id).message(text);
    return r.pause ? runs.chat(id).resolve(r.pause.id, true) : r;
}

function window(runs: RunRegistry, id: string) {
    const seen: StreamItem[] = [];
    const close = runs.open(id, (i) => seen.push(i));
    const chat = () => seen.filter((i) => i.kind === "chat").map((i) => `${(i as unknown as { type: string }).type}: ${(i as unknown as { text: string }).text}`);
    return { seen, close, chat };
}

describe("panel windows", () => {
    it("each window has its own chat, cart, pauses and diagram lines", async () => {
        const { runs } = registry();
        const a = window(runs, "a");
        const b = window(runs, "b");
        await runs.chat("a").message("Search for a jacket");
        const added = await add(runs, "a", "Add the jacket in size M to the cart");
        expect(added.reply).toMatch(/^Added\. 1 item in the cart/);
        const cartB = await runs.chat("b").message("Show me the cart");
        expect(cartB.reply).toBe("The cart is empty.");

        expect(a.chat()).toEqual(["user: Search for a jacket", expect.stringMatching(/^reply: /), "user: Add the jacket in size M to the cart", "consent: ", expect.stringMatching(/^reply: Added/)]);
        expect(b.chat()).toEqual(["user: Show me the cart", "reply: The cart is empty."]);

        const pause = await runs.chat("a").message("Proceed to checkout");
        expect(pause.pause?.kind).toBe("consent");
        expect(runs.chat("a").info().pause).toBeDefined();
        expect(runs.chat("b").info().pause).toBeUndefined();
        // A's card can't be answered from B.
        const stale = await runs.chat("b").resolve(pause.pause!.id, true);
        expect(stale.reply ?? stale.error).toMatch(/no longer active/);
        expect(runs.chat("a").info().pause).toBeDefined();
        a.close();
        b.close();
    });

    it("the Company's events go only to the window whose Session or request they are about", async () => {
        const { runs, sids } = registry();
        const a = window(runs, "a");
        const b = window(runs, "b");
        await runs.chat("a").message("Search for a jacket");
        await runs.chat("b").message("Search for a jacket");
        const audit = (w: { seen: StreamItem[] }) => w.seen.filter((i) => i.kind === "audit").map((i) => (i as { event: AuditEvent }).event.action);

        runs.route(event({ sid: sids[0], action: "GET /products" }));
        runs.route(event({ requestId: "jti2", action: "session.rejected" })); // no sid: by request id
        runs.route(event({ sid: "someone-else", action: "GET /orders" }));
        runs.route(event({ action: "signin.login" })); // about no run
        expect(audit(a)).toEqual(["GET /products"]);
        expect(audit(b)).toEqual(["session.rejected"]);
        a.close();
        b.close();
    });

    it("Restart in one window starts only that run over; the other keeps chat, cart and stream", async () => {
        const { runs, sids } = registry();
        const a = window(runs, "a");
        const b = window(runs, "b");
        await add(runs, "a", "Add the jacket in size M to the cart");
        await add(runs, "b", "Add the jacket in size M to the cart");
        await runs.restart("a", { brain: "rules" });

        expect(a.seen.at(-1)).toEqual({ kind: "act", status: "reset" });
        expect(b.seen.some((i) => i.kind === "act" && i.status === "reset")).toBe(false);
        expect((await runs.chat("a").message("Show me the cart")).reply).toBe("The cart is empty.");
        expect((await runs.chat("b").message("Show me the cart")).reply).toMatch(/^1 item in the cart|In the cart: Stormline Jacket/);
        // A's old Session is forgotten: its events reach nobody.
        const before = a.seen.length + b.seen.length;
        runs.route(event({ sid: sids[0] }));
        expect(a.seen.length + b.seen.length).toBe(before);
        a.close();
        b.close();
    });

    it("idle runs with no open window expire; the number of runs is bounded", async () => {
        let t = 0;
        const limits = { ...config.chat.runs, maxRuns: 2, idleSeconds: 60 };
        const { runs } = registry(limits, () => t);
        const a = window(runs, "a");
        const b = window(runs, "b");
        expect(() => runs.chat("c")).toThrow(RunLimitError); // both windows open
        b.close();
        runs.chat("c"); // b's run makes room
        expect(runs.size).toBe(2);
        a.close();
        t += 61_000;
        runs.sweep();
        expect(runs.size).toBe(0);
    });
});
