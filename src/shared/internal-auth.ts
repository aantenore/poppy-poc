// Internal context between the gateway and internal services.
// The gateway verifies the Session header and access token at the edge and passes the verified
// identity inward in a short-lived service token; the Session JWT and access token never leave the
// gateway (guides, "Internal services"). Each service verifies the service token and checks scopes
// again itself (zero trust).
import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT, type CryptoKey, type JWK } from "jose";

export type InternalContext = {
    gateway: string; // which gateway issued the token
    brand: string;
    sid: string | undefined;
    clientId: string | undefined;
    userId: string | undefined; // the Personal Agent's User ID for the Company
    accountId: string | undefined; // set only on signed-in requests
    scopes: string[];
    requestId: string;
};

const TYP = "aurora-internal+jwt";

export class InternalTokenSigner {
    readonly issuer: string;
    private key!: CryptoKey;
    private publicJwk!: JWK;
    private ttl: number;

    private constructor(issuer: string, ttlSeconds: number) {
        this.issuer = issuer;
        this.ttl = ttlSeconds;
    }

    static async create(issuer: string, ttlSeconds: number): Promise<InternalTokenSigner> {
        const s = new InternalTokenSigner(issuer, ttlSeconds);
        const { privateKey, publicKey } = await generateKeyPair("ES256");
        s.key = privateKey;
        s.publicJwk = { ...(await exportJWK(publicKey)), kid: randomUUID(), alg: "ES256", use: "sig" };
        return s;
    }

    jwks(): { keys: JWK[] } {
        return { keys: [this.publicJwk] };
    }

    async sign(audience: string, ctx: Omit<InternalContext, "gateway">): Promise<string> {
        return new SignJWT({
            brand: ctx.brand,
            sid: ctx.sid,
            client_id: ctx.clientId,
            uid: ctx.userId,
            acct: ctx.accountId,
            scope: ctx.scopes.join(" "),
            rid: ctx.requestId,
        })
            .setProtectedHeader({ alg: "ES256", typ: TYP, kid: this.publicJwk.kid })
            .setIssuer(this.issuer)
            .setAudience(audience)
            .setIssuedAt()
            .setExpirationTime(`${this.ttl}s`)
            .sign(this.key);
    }
}

export class InternalAuthError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

// Verifies service tokens from any configured gateway; key sets are fetched over the internal network.
export class InternalTokenVerifier {
    private service: string;
    private issuers: Record<string, string>;
    private sets = new Map<string, { jwks: ReturnType<typeof createLocalJWKSet>; at: number }>();
    private fetchImpl: typeof fetch;

    constructor(service: string, issuers: Record<string, string>, fetchImpl: typeof fetch = fetch) {
        this.service = service;
        this.issuers = issuers;
        this.fetchImpl = fetchImpl;
    }

    private async keySet(issuer: string, refresh: boolean) {
        const cached = this.sets.get(issuer);
        if (cached && !refresh) return cached.jwks;
        if (cached && Date.now() - cached.at < 5000) return cached.jwks;
        const url = this.issuers[issuer];
        const res = await this.fetchImpl(url, { redirect: "error" });
        if (!res.ok) throw new InternalAuthError(401, "unauthorized", "gateway key set unavailable");
        const jwks = createLocalJWKSet((await res.json()) as { keys: JWK[] });
        this.sets.set(issuer, { jwks, at: Date.now() });
        return jwks;
    }

    async verify(authorization: string | undefined): Promise<InternalContext> {
        const token = authorization?.match(/^Bearer (.+)$/)?.[1];
        if (!token) throw new InternalAuthError(401, "unauthorized", "service token missing");
        let iss: string;
        try {
            iss = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).iss;
        } catch {
            throw new InternalAuthError(401, "unauthorized", "service token malformed");
        }
        if (!(iss in this.issuers)) throw new InternalAuthError(401, "unauthorized", "unknown gateway");
        const attempt = async (refresh: boolean) =>
            jwtVerify(token, await this.keySet(iss, refresh), { issuer: iss, audience: this.service, typ: TYP, algorithms: ["ES256"] });
        let payload: Record<string, unknown>;
        try {
            ({ payload } = await attempt(false));
        } catch {
            try {
                ({ payload } = await attempt(true)); // the gateway may have restarted with a new key
            } catch {
                throw new InternalAuthError(401, "unauthorized", "service token invalid");
            }
        }
        const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);
        return {
            gateway: iss,
            brand: String(payload.brand),
            sid: str(payload.sid),
            clientId: str(payload.client_id),
            userId: str(payload.uid),
            accountId: str(payload.acct),
            scopes: typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [],
            requestId: String(payload.rid),
        };
    }
}

// Zero trust: services check the scope themselves.
export function requireScope(ctx: InternalContext, scope: string): void {
    if (!ctx.accountId) throw new InternalAuthError(401, "account_required", `requires ${scope}`);
    if (!ctx.scopes.includes(scope)) throw new InternalAuthError(403, "insufficient_scope", `requires ${scope}`);
}
