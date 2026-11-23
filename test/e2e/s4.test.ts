import { describe, expect, it } from "vitest";
import { failedSteps, runScenario } from "./helpers.ts";

describe("S4 Consenso minimo e incrementale", () => {
    it("reads with orders:read, gets 403 for a return, then succeeds after signing in again with every scope", async () => {
        const r = await runScenario("S4");
        expect(r.status, failedSteps(r)).toBe("ok");
        // The Personal Agent never sees Marta's password: only her browser posts it.
        const agentForms = r.calls.filter((c) => (c as { actor?: string }).actor !== "Browser di Marta");
        expect(JSON.stringify(agentForms)).not.toMatch(/"password"/);
    });
});
