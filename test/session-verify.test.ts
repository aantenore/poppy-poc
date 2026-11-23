// Session header verification (spec 5.2, 5.3, 3.4).
import { beforeEach, describe, expect, it } from "vitest";
import {
    createDelegation,
    generateAgentKey,
    randomId,
    signSessionJwt,
    type AgentKeys,
    type Delegation,
} from "../src/agent/signer.ts";
import { JtiCache, SessionCheckError, SessionVerifier, type RequestFacts } from "../src/shared/session-verify.ts";

const ISSUER = "https://login.example.test";
const CLIENT = "https://agent.example.test/agent.json";
const URL_ = "https://shop.example.test/api/v1/session";

let key: AgentKeys;
let delegation: Delegation;
let verifier: SessionVerifier;
let blocked: Set<string>;

function deps(extra: Partial<ConstructorParameters<typeof SessionVerifier>[0]> = {}) {
    const jtis = new JtiCache();
    return {
        identifier: ISSUER,
        servedVersions: ["1.0"],
        iatWindowSeconds: 60,
        maxDelegationSeconds: 86400,
        resolveClient: async () => ({
            metadata: { client_id: CLIENT, jwks_uri: "https://agent.example.test/jwks.json" },
            keys: [key.publicJwk],
        }),
        isBlocked: (id: string) => blocked.has(id),
        rememberJti: (k: string, ttl: number) => jtis.remember(k, ttl),
        ...extra,
    };
}

async function facts(over: Partial<RequestFacts> = {}, jwtOver: Parameters<typeof signSessionJwt>[2] = {}, claimsOver = {}): Promise<RequestFacts> {
    const header = await signSessionJwt(
        { clientId: CLIENT, audience: ISSUER, sid: "sid_abc", userId: "usr_1", method: "GET", url: URL_, ...claimsOver },
        delegation,
        jwtOver,
    );
    return {
        method: "GET",
        publicUrl: URL_,
        sessionHeader: header,
        versionHeader: "1.0",
        extensionsHeader: undefined,
        accessToken: undefined,
        ...over,
    };
}

async function expectError(p: Promise<unknown>, error = "invalid_session") {
    const e = await p.then(() => undefined, (x) => x);
    expect(e).toBeInstanceOf(SessionCheckError);
    expect((e as SessionCheckError).error).toBe(error);
}

beforeEach(async () => {
    key = await generateAgentKey("ES256");
    delegation = await createDelegation(CLIENT, key, 3600);
    blocked = new Set();
    verifier = new SessionVerifier(deps());
});

describe("Session header", () => {
    it("accepts a valid signed-out Session JWT", async () => {
        const v = await verifier.verify(await facts());
        expect(v).toMatchObject({ clientId: CLIENT, sid: "sid_abc", userId: "usr_1", protocolVersion: "1.0" });
    });

    it("accepts a delegation signed with PS384", async () => {
        key = await generateAgentKey("PS384");
        delegation = await createDelegation(CLIENT, key, 3600);
        await expect(verifier.verify(await facts())).resolves.toBeTruthy();
    });

    it("ignores the query when comparing htu", async () => {
        await expect(verifier.verify(await facts({ publicUrl: `${URL_}?cursor=x` }))).resolves.toBeTruthy();
    });

    it("rejects a missing header", async () => {
        await expectError(verifier.verify(await facts({ sessionHeader: undefined })));
    });

    it("rejects a missing or incompatible Poppy-Version with version_unsupported", async () => {
        await expectError(verifier.verify(await facts({ versionHeader: undefined })), "version_unsupported");
        await expectError(verifier.verify(await facts({ versionHeader: "2.0" })), "version_unsupported");
    });

    it("accepts a compatible minor version", async () => {
        await expect(verifier.verify(await facts({ versionHeader: "1.1" }))).resolves.toBeTruthy();
    });

    it("rejects a JWT signed directly with the jwks_uri key (no delegation)", async () => {
        await expectError(verifier.verify(await facts({}, { noDelegation: true, signWith: key })));
    });

    it("rejects a wrong typ", async () => {
        await expectError(verifier.verify(await facts({}, { typ: "JWT" })));
    });

    it("rejects a delegation with the wrong typ", async () => {
        delegation = await createDelegation(CLIENT, key, 3600, { typ: "JWT" });
        await expectError(verifier.verify(await facts()));
    });

    it("rejects a delegation lasting more than 24 hours", async () => {
        delegation = await createDelegation(CLIENT, key, 86401);
        await expectError(verifier.verify(await facts()));
    });

    it("rejects an expired delegation", async () => {
        delegation = await createDelegation(CLIENT, key, 60, { iatShift: -120 });
        await expectError(verifier.verify(await facts()));
    });

    it("rejects a delegation signed by an unknown key", async () => {
        const other = await generateAgentKey();
        delegation = await createDelegation(CLIENT, other, 3600);
        await expectError(verifier.verify(await facts()));
    });

    it("rejects the wrong audience", async () => {
        await expectError(verifier.verify(await facts({}, {}, { audience: "https://other.example.test" })));
    });

    it("rejects htm and htu that don't match the request", async () => {
        await expectError(verifier.verify(await facts({ method: "POST" })));
        await expectError(verifier.verify(await facts({ publicUrl: "https://shop.example.test/api/v1/other" })));
    });

    it("rejects iat outside the window", async () => {
        const old = Math.floor(Date.now() / 1000) - 120;
        await expectError(verifier.verify(await facts({}, { iat: old })));
    });

    it("rejects ath without an access token, and a wrong ath with one", async () => {
        await expectError(verifier.verify(await facts({}, { ath: "abc" })));
        await expectError(verifier.verify(await facts({ accessToken: "tok_1" }, {}, { accessToken: "tok_2" })));
    });

    it("accepts ath matching the access token", async () => {
        await expect(verifier.verify(await facts({ accessToken: "tok_1" }, {}, { accessToken: "tok_1" }))).resolves.toBeTruthy();
    });

    it("rejects a replayed jti", async () => {
        const f = await facts({}, { jti: randomId() });
        await verifier.verify(f);
        await expectError(verifier.verify(f));
    });

    it("rejects a blocked client", async () => {
        blocked.add(CLIENT);
        await expectError(verifier.verify(await facts()));
    });

    it("rejects a kid that isn't the delegated key's thumbprint", async () => {
        const other = await createDelegation(CLIENT, key, 3600);
        const header = await signSessionJwt(
            { clientId: CLIENT, audience: ISSUER, sid: "s", userId: "u", method: "GET", url: URL_ },
            { ...delegation, thumbprint: other.thumbprint },
        );
        await expectError(verifier.verify({ ...(await facts()), sessionHeader: header }));
    });
});
