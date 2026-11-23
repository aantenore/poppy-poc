// Personal Agent signing: delegations and Session JWTs (spec 5.2), client assertions (4.1).
// Keys stay in this module; callers never see private keys or the signed values' contents.
import { randomBytes } from "node:crypto";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from "jose";
import { accessTokenHash } from "../shared/session-verify.ts";

export function randomId(bytes = 16): string {
    return randomBytes(bytes).toString("base64url");
}

export type AgentKeys = { privateKey: CryptoKey; publicJwk: JWK; kid: string; alg: "ES256" | "PS384" };

export async function generateAgentKey(alg: "ES256" | "PS384" = "ES256"): Promise<AgentKeys> {
    const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
    const jwk = await exportJWK(publicKey);
    const kid = await calculateJwkThumbprint(jwk, "sha256");
    return { privateKey, publicJwk: { ...jwk, kid, alg, use: "sig" }, kid, alg };
}

export type Delegation = { token: string; privateKey: CryptoKey; thumbprint: string; expiresAt: number };

// A delegated key for one User ID (5.2). Lifetime in seconds, at most 24 hours.
export async function createDelegation(
    clientId: string,
    signer: AgentKeys,
    lifetimeSeconds: number,
    overrides: { typ?: string; iatShift?: number } = {},
): Promise<Delegation> {
    const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
    const cnf = await exportJWK(publicKey);
    const thumbprint = await calculateJwkThumbprint(cnf, "sha256");
    const iat = Math.floor(Date.now() / 1000) + (overrides.iatShift ?? 0);
    const token = await new SignJWT({ cnf: { jwk: cnf } })
        .setProtectedHeader({ alg: signer.alg, typ: overrides.typ ?? "poppy-delegation+jwt", kid: signer.kid })
        .setIssuer(clientId)
        .setIssuedAt(iat)
        .setExpirationTime(iat + lifetimeSeconds)
        .setJti(randomId())
        .sign(signer.privateKey);
    return { token, privateKey, thumbprint, expiresAt: (iat + lifetimeSeconds) * 1000 };
}

export type SessionClaims = {
    clientId: string;
    audience: string;
    sid: string;
    userId: string;
    agentId?: string;
    method: string;
    url: string;
    accessToken?: string;
};

export async function signSessionJwt(
    claims: SessionClaims,
    delegation: Delegation,
    overrides: { typ?: string; iat?: number; jti?: string; ath?: string; noDelegation?: boolean; signWith?: AgentKeys } = {},
): Promise<string> {
    const u = new URL(claims.url);
    u.search = "";
    u.hash = "";
    const payload: Record<string, unknown> = {
        sid: claims.sid,
        sub: claims.userId,
        htm: claims.method.toUpperCase(),
        htu: u.href,
    };
    if (claims.agentId) payload.agent_id = claims.agentId;
    if (overrides.ath !== undefined) payload.ath = overrides.ath;
    else if (claims.accessToken) payload.ath = accessTokenHash(claims.accessToken);
    const header: Record<string, unknown> = {
        alg: overrides.signWith ? overrides.signWith.alg : "ES256",
        typ: overrides.typ ?? "poppy-session+jwt",
        kid: overrides.signWith ? overrides.signWith.kid : delegation.thumbprint,
    };
    if (!overrides.noDelegation) header.poppy_dlg = delegation.token;
    return new SignJWT(payload)
        .setProtectedHeader(header as never)
        .setIssuer(claims.clientId)
        .setAudience(claims.audience)
        .setIssuedAt(overrides.iat ?? Math.floor(Date.now() / 1000))
        .setJti(overrides.jti ?? randomId())
        .sign(overrides.signWith ? overrides.signWith.privateKey : delegation.privateKey);
}

// RFC 7523 client assertion addressed to the issuer (4.1).
export async function signClientAssertion(clientId: string, issuer: string, key: AgentKeys): Promise<string> {
    const iat = Math.floor(Date.now() / 1000);
    return new SignJWT({})
        .setProtectedHeader({ alg: key.alg, kid: key.kid })
        .setIssuer(clientId)
        .setSubject(clientId)
        .setAudience(issuer)
        .setIssuedAt(iat)
        .setExpirationTime(iat + 120)
        .setJti(randomId())
        .sign(key.privateKey);
}
