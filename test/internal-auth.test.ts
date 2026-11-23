// Internal context between gateway and services (zero trust).
import { describe, expect, it } from "vitest";
import { InternalAuthError, InternalTokenSigner, InternalTokenVerifier, requireScope } from "../src/shared/internal-auth.ts";

async function setup() {
    const signer = await InternalTokenSigner.create("gateway-x", 30);
    const fakeFetch = (async () => new Response(JSON.stringify(signer.jwks()))) as unknown as typeof fetch;
    const verifier = new InternalTokenVerifier("orders", { "gateway-x": "http://gw/internal/jwks" }, fakeFetch);
    return { signer, verifier };
}

const ctx = { brand: "b", sid: "s", clientId: "c", userId: "u", accountId: "acc", scopes: ["orders:read"], requestId: "r" };

describe("internal service tokens", () => {
    it("carries the verified context to the service", async () => {
        const { signer, verifier } = await setup();
        const v = await verifier.verify(`Bearer ${await signer.sign("orders", ctx)}`);
        expect(v).toMatchObject({ gateway: "gateway-x", sid: "s", accountId: "acc", scopes: ["orders:read"] });
    });

    it("rejects a token for another service, or from an unknown gateway", async () => {
        const { signer, verifier } = await setup();
        await expect(verifier.verify(`Bearer ${await signer.sign("payments", ctx)}`)).rejects.toBeInstanceOf(InternalAuthError);
        const other = await InternalTokenSigner.create("gateway-y", 30);
        await expect(verifier.verify(`Bearer ${await other.sign("orders", ctx)}`)).rejects.toBeInstanceOf(InternalAuthError);
        await expect(verifier.verify(undefined)).rejects.toBeInstanceOf(InternalAuthError);
    });

    it("services re-check scopes themselves", () => {
        const base = { gateway: "g", ...ctx };
        expect(() => requireScope(base, "orders:read")).not.toThrow();
        expect(() => requireScope(base, "returns:create")).toThrow(/returns:create/);
        expect(() => requireScope({ ...base, accountId: undefined }, "orders:read")).toThrow();
    });
});
