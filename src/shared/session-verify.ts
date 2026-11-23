// Verifying the Session header: spec 5.2 (claims, Delegated keys) and 5.3 (verification),
// plus the Poppy-Version check of 3.4. Session lookup happens in the caller (5.3 step 4).
import { createHash } from "node:crypto";
import {
    calculateJwkThumbprint,
    decodeJwt,
    decodeProtectedHeader,
    importJWK,
    jwtVerify,
    type JWK,
    type JWTPayload,
} from "jose";
import type { ResolvedClient } from "./client-metadata.ts";

export type SessionError = "invalid_session" | "version_unsupported";

export class SessionCheckError extends Error {
    readonly error: SessionError;
    constructor(error: SessionError, reason: string) {
        super(reason);
        this.error = error;
    }
}

export type VerifiedSession = {
    clientId: string;
    sid: string;
    userId: string;
    agentId: string | undefined;
    jti: string;
    protocolVersion: string;
    extensions: string | undefined;
};

export type VerifierDeps = {
    identifier: string; // Company identifier: the issuer (3.2)
    servedVersions: string[]; // "major.minor" documents the Company serves
    iatWindowSeconds: number;
    maxDelegationSeconds: number;
    resolveClient: (clientId: string, opts?: { refetchKeys?: boolean }) => Promise<ResolvedClient>;
    isBlocked: (clientId: string) => boolean | Promise<boolean>;
    // Insert-if-absent; false when the jti was already seen within ttlSeconds.
    rememberJti: (key: string, ttlSeconds: number) => boolean;
    now?: () => number; // milliseconds
};

export type RequestFacts = {
    method: string;
    publicUrl: string; // the URL the Personal Agent used, built from the configured public origin
    sessionHeader: string | undefined;
    versionHeader: string | undefined;
    extensionsHeader: string | undefined;
    accessToken: string | undefined;
};

const ID_CHARS = /^[A-Za-z0-9_-]{1,256}$/;

function fail(reason: string): never {
    throw new SessionCheckError("invalid_session", reason);
}

// Two versions are compatible when the major matches (and, before 1.0, the minor) (3.4).
export function versionCompatible(requested: string, served: string): boolean {
    const r = requested.match(/^(\d+)\.(\d+)$/);
    const s = served.match(/^(\d+)\.(\d+)$/);
    if (!r || !s) return false;
    if (r[1] !== s[1]) return false;
    return r[1] !== "0" || r[2] === s[2];
}

export function checkVersion(versionHeader: string | undefined, served: string[]): string {
    const v = versionHeader?.trim();
    if (!v || !served.some((s) => versionCompatible(v, s)))
        throw new SessionCheckError("version_unsupported", "Poppy-Version missing or not served");
    return v;
}

// RFC 9449 4.3: compare without query and fragment, after syntax-based normalization.
export function normalizeHtu(url: string): string {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    return u.href;
}

export function accessTokenHash(token: string): string {
    return createHash("sha256").update(token, "ascii").digest("base64url");
}

type VerifiedDelegation = { cnf: JWK; expiresAt: number };

export class SessionVerifier {
    private deps: VerifierDeps;
    // Keyed by the SHA-256 of the whole delegation, never by its jti (guides).
    private delegations = new Map<string, VerifiedDelegation>();

    constructor(deps: VerifierDeps) {
        this.deps = deps;
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    async verify(req: RequestFacts): Promise<VerifiedSession> {
        if (!req.sessionHeader) fail("Poppy-Session header missing");
        const protocolVersion = checkVersion(req.versionHeader, this.deps.servedVersions);
        const token = req.sessionHeader.trim();

        let header: ReturnType<typeof decodeProtectedHeader>;
        let unverified: JWTPayload;
        try {
            header = decodeProtectedHeader(token);
            unverified = decodeJwt(token);
        } catch {
            fail("Session JWT is malformed");
        }
        if (header.typ !== "poppy-session+jwt") fail("typ must be poppy-session+jwt");
        if (header.alg !== "ES256") fail("alg must be ES256");
        if (typeof header.poppy_dlg !== "string") fail("no delegation in poppy_dlg");
        if (typeof header.kid !== "string") fail("kid missing");
        if (header.jku || header.x5u || header.jwk) fail("keys are never taken from the JWT header");

        const clientId = unverified.iss;
        if (typeof clientId !== "string" || !clientId.startsWith("https://")) fail("iss must be an HTTPS client_id");
        if (await this.deps.isBlocked(clientId)) fail("client refused");

        // Delegated keys, steps 1-2.
        const cnf = await this.verifyDelegation(header.poppy_dlg, clientId);

        // Step 3: Session JWT signature with cnf.jwk, and kid is its thumbprint (RFC 7638).
        if ((await calculateJwkThumbprint(cnf, "sha256")) !== header.kid) fail("kid is not the delegated key's thumbprint");
        let payload: JWTPayload;
        try {
            const key = await importJWK(cnf, "ES256");
            ({ payload } = await jwtVerify(token, key, {
                algorithms: ["ES256"],
                typ: "poppy-session+jwt",
                currentDate: new Date(this.now()),
            }));
        } catch {
            fail("Session JWT signature or time claims invalid");
        }

        // 5.2 claims; 5.3 step 2.
        if (payload.iss !== clientId) fail("iss mismatch");
        if (typeof payload.aud !== "string" || payload.aud !== this.deps.identifier) fail("aud must be the Company identifier");
        const { sid, sub, htm, htu, iat, jti } = payload as Record<string, unknown>;
        if (typeof sid !== "string" || !ID_CHARS.test(sid)) fail("sid missing or malformed");
        if (typeof sub !== "string" || sub.length === 0) fail("sub missing");
        if (typeof jti !== "string" || jti.length === 0) fail("jti missing");
        if (typeof htm !== "string" || htm !== req.method.toUpperCase()) fail("htm doesn't match the request");
        if (typeof htu !== "string") fail("htu missing");
        let htuOk = false;
        try {
            htuOk = normalizeHtu(htu) === normalizeHtu(req.publicUrl);
        } catch {
            htuOk = false;
        }
        if (!htuOk) fail("htu doesn't match the request");
        if (typeof iat !== "number") fail("iat missing");
        const skew = Math.abs(this.now() / 1000 - iat);
        if (skew > this.deps.iatWindowSeconds) fail("iat outside the acceptance window");
        const agentId = (payload as Record<string, unknown>).agent_id;
        if (agentId !== undefined && typeof agentId !== "string") fail("agent_id must be a string");

        // Step 3 of 5.3: ath.
        const ath = (payload as Record<string, unknown>).ath;
        if (req.accessToken) {
            if (ath !== accessTokenHash(req.accessToken)) fail("ath doesn't match the access token");
        } else if (ath !== undefined) fail("ath without an access token");

        // Replayed JWTs (5.3): reject a reused jti within the window.
        if (!this.deps.rememberJti(`${clientId} ${jti}`, this.deps.iatWindowSeconds * 2)) fail("Session JWT replayed");

        return {
            clientId,
            sid,
            userId: sub,
            agentId: agentId as string | undefined,
            jti,
            protocolVersion,
            extensions: req.extensionsHeader,
        };
    }

    private async verifyDelegation(dlg: string, clientId: string): Promise<JWK> {
        const cacheKey = createHash("sha256").update(dlg).digest("base64url");
        const cached = this.delegations.get(cacheKey);
        if (cached && cached.expiresAt > this.now()) return cached.cnf;

        let dh: ReturnType<typeof decodeProtectedHeader>;
        try {
            dh = decodeProtectedHeader(dlg);
        } catch {
            fail("delegation is malformed");
        }
        if (dh.typ !== "poppy-delegation+jwt") fail("delegation typ must be poppy-delegation+jwt");
        if (dh.alg !== "ES256" && dh.alg !== "PS384") fail("delegation alg must be ES256 or PS384");
        if (typeof dh.kid !== "string") fail("delegation kid missing");

        let client: ResolvedClient;
        try {
            client = await this.deps.resolveClient(clientId);
            if (!client.keys.some((k) => k.kid === dh.kid)) client = await this.deps.resolveClient(clientId, { refetchKeys: true });
        } catch {
            fail("client metadata could not be verified");
        }
        const jwk = client.keys.find((k) => k.kid === dh.kid);
        if (!jwk) fail("delegation kid not in jwks_uri");

        let payload: JWTPayload;
        try {
            const key = await importJWK(jwk, dh.alg);
            ({ payload } = await jwtVerify(dlg, key, {
                algorithms: [dh.alg],
                typ: "poppy-delegation+jwt",
                currentDate: new Date(this.now()),
            }));
        } catch {
            fail("delegation signature invalid or expired");
        }
        if (payload.iss !== clientId) fail("delegation iss doesn't match");
        if (typeof payload.iat !== "number" || typeof payload.exp !== "number") fail("delegation iat/exp missing");
        if (payload.exp - payload.iat > this.deps.maxDelegationSeconds) fail("delegation lasts too long");
        const cnf = (payload.cnf as { jwk?: JWK } | undefined)?.jwk;
        if (!cnf || cnf.kty !== "EC" || cnf.crv !== "P-256" || "d" in cnf) fail("delegation cnf.jwk invalid");
        const publicCnf: JWK = { kty: cnf.kty, crv: cnf.crv, x: cnf.x, y: cnf.y };
        this.delegations.set(cacheKey, { cnf: publicCnf, expiresAt: payload.exp * 1000 });
        return publicCnf;
    }
}

// Process-local replay cache with expiry; insert-if-absent.
export class JtiCache {
    private seen = new Map<string, number>();
    private now: () => number;
    constructor(now: () => number = () => Date.now()) {
        this.now = now;
    }
    remember(key: string, ttlSeconds: number): boolean {
        const t = this.now();
        if (this.seen.size > 10000) for (const [k, exp] of this.seen) if (exp <= t) this.seen.delete(k);
        const exp = this.seen.get(key);
        if (exp !== undefined && exp > t) return false;
        this.seen.set(key, t + ttlSeconds * 1000);
        return true;
    }
    clear(): void {
        this.seen.clear();
    }
}
