import { describe, expect, it } from "vitest";
import { failedSteps, runScenario } from "./helpers.ts";

for (const [id, title] of [
    ["S5", "orchestrated return, idempotency, payments timeout without double refund, sid in every service"],
    ["S7", "browser join signed out and with poppy:browser-sign-in"],
    ["S8", "revocation, replay, wrong claims, scope not granted, one agent blocked"],
    ["S9", "two Personal Agents for the same User"],
] as const) {
    describe(id, () => {
        it(title, async () => {
            const r = await runScenario(id);
            expect(r.status, failedSteps(r)).toBe("ok");
        });
    });
}
