import { describe, expect, it } from "vitest";
import { failedSteps, runScenario } from "./helpers.ts";

describe("S1 Fiducia e discovery", () => {
    it("trusts the brand and rejects both lookalikes", async () => {
        const r = await runScenario("S1");
        expect(r.status, failedSteps(r)).toBe("ok");
        expect(r.steps.map((s) => s.ok)).toEqual([true, true, true]);
    });
});

describe("S2 Anonimo utile", () => {
    it("reads the same availability via OpenAPI and MCP, sees the excluded task and sends feedback", async () => {
        const r = await runScenario("S2");
        expect(r.status, failedSteps(r)).toBe("ok");
        // Signed out: every call to the brand carries a Session JWT and no access token.
        const brandCalls = r.calls.filter((c) => c.url.includes("aurora-outdoor.localhost/") && !c.url.includes("/openapi.json") && !c.url.includes("/.well-known/"));
        expect(brandCalls.length).toBeGreaterThan(0);
        for (const c of brandCalls) {
            expect(c.credentials.sessionJwt).toBeDefined();
            expect(c.credentials.accessToken).toBeUndefined();
        }
    });
});
