// Personal Agent identity (spec 4.1): the client_id is an HTTPS URL that serves the client metadata
// document; its jwks_uri holds the keys that sign delegations (5.2) and client assertions.
// Metadata and key sets are cached within configured bounds; an unknown kid triggers one refetch,
// rate limited per client.
import type { JWK } from "jose";
import { fetchJson, type FetchPolicy } from "./safe-fetch.ts";

export type ClientMetadata = {
    client_id: string;
    client_name?: string;
    logo_uri?: string;
    jwks_uri: string;
    redirect_uris?: string[];
    token_endpoint_auth_method?: string;
};

export type ResolvedClient = { metadata: ClientMetadata; keys: JWK[] };

export class ClientMetadataError extends Error {}

export type CacheBounds = { cacheMinSeconds: number; cacheMaxSeconds: number };

function isLoopbackRedirect(uri: URL): boolean {
    return uri.protocol === "http:" && (uri.hostname === "127.0.0.1" || uri.hostname === "[::1]");
}

// Validation of the document against 4.1. Exported for tests and the login server.
export function validateClientMetadata(clientId: string, body: unknown): ClientMetadata {
    if (!body || typeof body !== "object") throw new ClientMetadataError("metadata is not an object");
    const m = body as Record<string, unknown>;
    if (m.client_id !== clientId) throw new ClientMetadataError("client_id doesn't equal its URL");
    const idUrl = new URL(clientId);
    if (typeof m.jwks_uri !== "string") throw new ClientMetadataError("jwks_uri missing");
    const jwksUrl = new URL(m.jwks_uri);
    if (jwksUrl.protocol !== "https:" || jwksUrl.host !== idUrl.host)
        throw new ClientMetadataError("jwks_uri must be HTTPS on the client_id's domain");
    if (m.redirect_uris !== undefined) {
        if (!Array.isArray(m.redirect_uris)) throw new ClientMetadataError("redirect_uris must be a list");
        for (const r of m.redirect_uris) {
            if (typeof r !== "string") throw new ClientMetadataError("redirect_uris entry is not a string");
            const u = new URL(r);
            if (!(u.protocol === "https:" && u.host === idUrl.host) && !isLoopbackRedirect(u))
                throw new ClientMetadataError("redirect_uris entry must be HTTPS on the client_id's domain");
        }
    }
    return m as unknown as ClientMetadata;
}

type Entry = { client: ResolvedClient; expiresAt: number; lastRefetch: number };

export class ClientRegistry {
    private cache = new Map<string, Entry>();
    private policy: FetchPolicy & CacheBounds;
    private now: () => number;

    constructor(policy: FetchPolicy & CacheBounds, now: () => number = () => Date.now()) {
        this.policy = policy;
        this.now = now;
    }

    private ttl(maxAge: number | undefined): number {
        const s = maxAge ?? this.policy.cacheMinSeconds;
        return Math.min(Math.max(s, this.policy.cacheMinSeconds), this.policy.cacheMaxSeconds) * 1000;
    }

    async resolve(clientId: string, opts: { refetchKeys?: boolean } = {}): Promise<ResolvedClient> {
        const cached = this.cache.get(clientId);
        const t = this.now();
        if (cached && cached.expiresAt > t && !opts.refetchKeys) return cached.client;
        // Unknown kid: refetch at most once every cacheMinSeconds.
        if (cached && opts.refetchKeys && t - cached.lastRefetch < this.policy.cacheMinSeconds * 1000)
            return cached.client;
        const meta = await fetchJson(clientId, this.policy);
        const metadata = validateClientMetadata(clientId, meta.body);
        const jwks = await fetchJson(metadata.jwks_uri, this.policy);
        const keys = (jwks.body as { keys?: unknown })?.keys;
        if (!Array.isArray(keys)) throw new ClientMetadataError("jwks_uri has no keys");
        if (keys.some((k) => k && typeof k === "object" && "d" in k))
            throw new ClientMetadataError("jwks_uri contains private key members");
        const client = { metadata, keys: keys as JWK[] };
        const ttl = Math.min(this.ttl(meta.maxAgeSeconds), this.ttl(jwks.maxAgeSeconds));
        this.cache.set(clientId, { client, expiresAt: t + ttl, lastRefetch: t });
        return client;
    }

    clear(): void {
        this.cache.clear();
    }
}
