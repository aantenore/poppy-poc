// The chat session behind the panel: settings survive a restart that leaves them out.
import { describe, expect, it } from "vitest";
import type { Environment } from "../../src/agent/environment.ts";
import { ChatService } from "../../src/agent/chat/service.ts";
import { NoopAudit } from "../../src/shared/audit.ts";
import { loadConfig } from "../../src/shared/config.ts";

describe("chat restart", () => {
    it("keeps the current settings for fields left out, and shows Marta's username, not her password", async () => {
        const env = { exclusive: <T>(fn: () => Promise<T>) => fn(), reset: async () => {}, userName: "marta" } as unknown as Environment;
        const chat = new ChatService({ config: loadConfig(), env, audit: new NoopAudit(), emit: () => {}, apiKey: undefined });
        expect(chat.info().settings).toEqual({ brain: "rules" }); // no key: the rule engine
        expect((await chat.restart({})).settings).toEqual({ brain: "rules" });
        expect((await chat.restart({ brain: undefined })).settings).toEqual({ brain: "rules" });
        const info = await chat.restart({ brain: "anthropic" }); // unavailable without a key
        expect(info.settings).toEqual({ brain: "rules" });
        expect(info.user).toBe("marta");
        expect(JSON.stringify(info)).not.toMatch(/password/i);
    });
});
