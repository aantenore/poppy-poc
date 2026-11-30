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
        expect(chat.info().settings).toEqual({ brain: "rules", catalogChannel: "openapi" }); // no key: the rule engine
        expect((await chat.restart({})).settings).toEqual({ brain: "rules", catalogChannel: "openapi" });
        expect((await chat.restart({ brain: undefined })).settings).toEqual({ brain: "rules", catalogChannel: "openapi" });
        const info = await chat.restart({ brain: "anthropic" }); // unavailable without a key
        expect(info.settings).toEqual({ brain: "rules", catalogChannel: "openapi" });
        expect(info.user).toBe("marta");
        expect(JSON.stringify(info)).not.toMatch(/password/i);
    });

    it("the catalogue channel changes without a new chat; a restart keeps it", async () => {
        let resets = 0;
        const env = { exclusive: <T>(fn: () => Promise<T>) => fn(), reset: async () => void resets++, userName: "marta" } as unknown as Environment;
        const chat = new ChatService({ config: loadConfig(), env, audit: new NoopAudit(), emit: () => {}, apiKey: undefined });
        expect(chat.info().mcpAvailable).toBe(true);
        expect(chat.setCatalogChannel("mcp").settings.catalogChannel).toBe("mcp");
        expect(resets).toBe(0);
        expect((await chat.restart({})).settings.catalogChannel).toBe("mcp");
    });
});
