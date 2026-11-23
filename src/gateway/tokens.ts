// Access token validation through the login server's introspection endpoint (RFC 7662).
// Opaque tokens let a revocation take effect on the next request (spec 5.5).
import { createHash } from "node:crypto";

export type TokenInfo = {
    active: true;
    clientId: string;
    accountId: string;
    scopes: string[];
    audience: string[];
    expiresAt: number;
};

export interface TokenIntrospector {
    introspect(token: string): Promise<TokenInfo | undefined>;
    clear(): void;
}

export class HttpIntrospector implements TokenIntrospector {
    private cache = new Map<string, { info: TokenInfo | undefined; until: number }>();
    private endpoint: string;
    private auth: string;
    private cacheMs: number;

    constructor(opts: { endpoint: string; clientId: string; clientSecret: string; cacheSeconds: number }) {
        this.endpoint = opts.endpoint;
        this.auth = `Basic ${Buffer.from(`${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`).toString("base64")}`;
        this.cacheMs = opts.cacheSeconds * 1000;
    }

    async introspect(token: string): Promise<TokenInfo | undefined> {
        // Cached by hash so the token itself isn't kept as a map key.
        const key = createHash("sha256").update(token).digest("base64url");
        const hit = this.cache.get(key);
        if (hit && hit.until > Date.now()) return hit.info;
        const res = await fetch(this.endpoint, {
            method: "POST",
            redirect: "error",
            headers: { authorization: this.auth, "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token, token_type_hint: "access_token" }),
        });
        if (!res.ok) throw new Error(`introspection failed with HTTP ${res.status}`);
        const body = (await res.json()) as Record<string, unknown>;
        let info: TokenInfo | undefined;
        if (body.active === true && body.token_type !== "refresh_token") {
            info = {
                active: true,
                clientId: String(body.client_id),
                accountId: String(body.sub),
                scopes: typeof body.scope === "string" ? body.scope.split(" ").filter(Boolean) : [],
                audience: Array.isArray(body.aud) ? body.aud.map(String) : body.aud ? [String(body.aud)] : [],
                expiresAt: Number(body.exp) * 1000,
            };
        }
        this.cache.set(key, { info, until: Date.now() + this.cacheMs });
        return info;
    }

    clear(): void {
        this.cache.clear();
    }
}
