import { describe, expect, it } from "vitest";
import { failedSteps, runScenario } from "./helpers.ts";

describe("S3 Rifiuto guidato", () => {
    it("401 with the needed scope at the API, authorization event in the conversation", async () => {
        const r = await runScenario("S3");
        expect(r.status, failedSteps(r)).toBe("ok");
    });
});

describe("S6 Da agente a persona", () => {
    it("responder moves from agent to human in the same conversation", async () => {
        const r = await runScenario("S6");
        expect(r.status, failedSteps(r)).toBe("ok");
    });
});
