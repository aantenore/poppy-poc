// The group's authorization server, built on oidc-provider.
// Poppy-specific behaviour (spec section 4) is added through the library's documented hooks:
// client_id metadata documents (4.1), assertion audience = issuer (4.1), a refresh token from every
// sign-in (4.4), one sign-in covering every resource (4.5), and protected_resources (3.2).
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { exportJWK, generateKeyPair } from "jose";
import Provider, { errors, type Configuration, type KoaContextWithOIDC } from "oidc-provider";
import type { AppConfig } from "../shared/config.ts";
import { hostAllowedPrivate, isNonPublicAddress } from "../shared/safe-fetch.ts";
import { validateClientMetadata } from "../shared/client-metadata.ts";

export type LoginDeps = {
    config: AppConfig;
    isBlocked: (clientId: string) => boolean | Promise<boolean>;
    gatewayClientSecret: string;
    findAccount: (id: string) => { accountId: string } | undefined;
};

// oidc-provider objects are untyped (see src/types/oidc-provider.d.ts).
type Any = any;
type Ctx = KoaContextWithOIDC;

export const GATEWAY_CLIENT_ID = "aurora-gateway";

// Resources the group offers Personal Agents (4.5): the default audience, valid at every brand,
// and each brand's MCP server, which accepts only tokens issued for its url (section 7).
export function mcpResource(brandOrigin: string): string {
    return `${brandOrigin}/mcp`;
}

export async function createProvider(deps: LoginDeps): Promise<Provider> {
    const { config } = deps;
    const allScopes = Object.keys(config.scopes);
    const mcpResources = config.brandsResolved.filter((b) => b.interfaces.includes("mcp")).map((b) => mcpResource(b.origin));

    const { privateKey } = await generateKeyPair("ES256", { extractable: true });
    const signingKey = { ...(await exportJWK(privateKey)), use: "sig", alg: "ES256", kid: randomBytes(8).toString("hex") };

    const configuration: Configuration = {
        clients: [
            {
                client_id: GATEWAY_CLIENT_ID,
                client_secret: deps.gatewayClientSecret,
                grant_types: [],
                response_types: [],
                redirect_uris: [],
                token_endpoint_auth_method: "client_secret_basic",
            },
        ],
        clientDefaults: {
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "private_key_jwt",
            id_token_signed_response_alg: "ES256",
        },
        clientAuthMethods: ["private_key_jwt", "client_secret_basic"],
        enabledJWA: {
            clientAuthSigningAlgValues: ["ES256", "PS384"], // 4.1: both required
        },
        jwks: { keys: [signingKey] },
        cookies: { keys: [randomBytes(32).toString("base64url")] },
        scopes: allScopes,
        responseTypes: ["code"],
        claims: { openid: ["sub"] },
        pkce: { required: () => true },
        ttl: {
            AccessToken: config.tokens.accessTokenSeconds,
            RefreshToken: config.tokens.refreshTokenSeconds,
            AuthorizationCode: 60,
            Interaction: 600,
            Session: 3600,
            Grant: config.tokens.refreshTokenSeconds,
            PushedAuthorizationRequest: 60,
        },
        rotateRefreshToken: true,
        // 4.4: every sign-in returns a refresh token.
        issueRefreshToken: async (_ctx: Ctx, client: Any) => client.grantTypeAllowed("refresh_token"),
        // 4.7: a new sign-in replaces the refresh token; it gets its own grant so that revoking the
        // replaced one doesn't revoke the new one.
        // Only the grant created by this interaction's consent; never an earlier one.
        loadExistingGrant: async (ctx: Ctx) => {
            const grantId = ctx.oidc.result?.consent?.grantId;
            return grantId ? ctx.oidc.provider.Grant.find(grantId) : undefined;
        },
        interactions: { url: (_ctx: Ctx, interaction: Any) => `/interaction/${interaction.uid}` },
        findAccount: async (_ctx: Ctx, id: string) => {
            const account = deps.findAccount(id);
            if (!account) return undefined;
            return { accountId: account.accountId, claims: async () => ({ sub: account.accountId }) };
        },
        discovery: {
            // 3.2: every domain whose issuer this is, plus resources with their own tokens.
            protected_resources: [...config.brandsResolved.map((b) => b.origin), ...mcpResources],
        },
        // 4.1: aud is the issuer, as a single string; iat and a jti are present; at most 5 minutes.
        assertJwtClientAuthClaimsAndHeader: async (ctx: Ctx, claims: Record<string, unknown>) => {
            if (typeof claims.aud !== "string" || claims.aud !== ctx.oidc.issuer)
                throw new errors.InvalidClientAuth("audience (aud) must equal the issuer identifier");
            if (typeof claims.iat !== "number" || typeof claims.jti !== "string" || claims.jti.length === 0)
                throw new errors.InvalidClientAuth("iat and jti are required");
            if (typeof claims.exp !== "number" || claims.exp - (claims.iat as number) > 300)
                throw new errors.InvalidClientAuth("client assertion must expire within 5 minutes of iat");
        },
        // Section 3: no private addresses unless configured on purpose for that host.
        fetch: async (url: string | URL | Request, options?: RequestInit) => {
            const target = new URL(url instanceof Request ? url.url : url);
            if (hostAllowedPrivate(target.hostname, config.allowPrivateHosts) && options) {
                delete (options as { dispatcher?: unknown }).dispatcher;
            }
            return fetch(url, options);
        },
        features: {
            devInteractions: { enabled: false },
            dPoP: { enabled: false }, // DPoP is out of scope (docs/DECISIONS.md)
            introspection: {
                enabled: true,
                allowedPolicy: async (_ctx: Ctx, client: Any) => client.clientId === GATEWAY_CLIENT_ID,
            },
            revocation: { enabled: true },
            pushedAuthorizationRequests: { enabled: true, requirePushedAuthorizationRequests: false },
            userinfo: { enabled: false },
            clientIdMetadataDocument: {
                enabled: true,
                ack: "draft-03",
                allowFetch: async (_ctx: Ctx, clientId: string) => {
                    if (await deps.isBlocked(clientId)) return false;
                    const host = new URL(clientId).hostname;
                    if (hostAllowedPrivate(host, config.allowPrivateHosts)) return true;
                    const addrs = await lookup(host, { all: true }).catch(() => []);
                    return addrs.length > 0 && addrs.every((a) => !isNonPublicAddress(a.address));
                },
                allowClient: async (_ctx: Ctx, client: Any) => {
                    if (await deps.isBlocked(client.clientId)) return false;
                    // 4.1: jwks_uri and redirect_uris on the client_id's domain.
                    try {
                        validateClientMetadata(client.clientId, client.metadata());
                        return true;
                    } catch {
                        return false;
                    }
                },
            },
            resourceIndicators: {
                enabled: true,
                // 4.5: a sign-in without resource covers every resource offered to Personal Agents;
                // a token request without resource gets the default (group-wide) token.
                defaultResource: async (_ctx: Ctx, _client: Any, oneOf?: string[]) =>
                    oneOf ? (oneOf.includes(config.group.defaultAudience) ? config.group.defaultAudience : oneOf) : [config.group.defaultAudience, ...mcpResources],
                useGrantedResource: async () => true,
                getResourceServerInfo: async (_ctx: Ctx, resource: string) => {
                    if (resource === config.group.defaultAudience) {
                        return {
                            scope: allScopes.join(" "),
                            audience: resource,
                            accessTokenTTL: config.tokens.accessTokenSeconds,
                            accessTokenFormat: "opaque",
                        };
                    }
                    if (mcpResources.includes(resource)) {
                        return {
                            scope: allScopes.filter((s) => s !== "poppy:browser-sign-in").join(" "),
                            audience: resource,
                            accessTokenTTL: config.tokens.accessTokenSeconds,
                            accessTokenFormat: "opaque",
                        };
                    }
                    throw new errors.InvalidTarget();
                },
            },
        },
    };

    const provider = new Provider(config.issuer, configuration);
    provider.proxy = true; // TLS ends at the edge, which sets X-Forwarded-*
    return provider;
}
