// Discovery documents for one brand, generated from configuration (spec 3, 3.1, 3.2, section 7).
import type { AppConfig, Brand } from "../shared/config.ts";

export const OPENAPI_PATH = "/openapi.json";
export const API_BASE = "/api/v1";
export const MCP_PATH = "/mcp";
// Scopes the MCP server's tools use: order history needs Marta's account (orders:read).
export const MCP_SCOPES = ["orders:read"];
export const mcpUrl = (brand: Brand) => `${brand.origin}${MCP_PATH}`;
export const mcpMetadataUrl = (brand: Brand) => `${brand.origin}/.well-known/oauth-protected-resource${MCP_PATH}`;

export function scopeDescriptions(config: AppConfig): { scopes: Record<string, string>; hints: Record<string, unknown> } {
    const scopes: Record<string, string> = {};
    const hints: Record<string, unknown> = {};
    for (const [name, s] of Object.entries(config.scopes)) {
        scopes[name] = s.description;
        if (s.hints) hints[name] = s.hints; // 4.7: both fields in every entry
    }
    return { scopes, hints };
}

// The OpenAPI API (catalogue, cart and checkout, orders and returns) and, if configured, the MCP
// server with the same catalogue search and availability.
export function buildPoppyJson(config: AppConfig, brand: Brand): Record<string, unknown> {
    const { scopes, hints } = scopeDescriptions(config);
    return {
        protocol_version: config.protocolVersion,
        organization: { name: brand.name, domain: brand.domain },
        auth: { issuer: config.issuer, scopes, scope_hints: hints },
        apis: [
            { type: "openapi", url: `${brand.origin}${OPENAPI_PATH}`, description: "Catalogue and availability, cart and checkout, orders and returns" },
            ...(brand.interfaces.includes("mcp") ? [{ type: "mcp", url: mcpUrl(brand), description: "Product search and availability by size without an account; order history with Marta's account (orders:read)" }] : []),
        ],
        web: {},
    };
}

export function buildProtectedResourceMetadata(config: AppConfig, brand: Brand): Record<string, unknown> {
    return {
        resource: brand.origin, // 3.2: exactly https://{organization.domain}
        authorization_servers: [config.issuer],
        scopes_supported: Object.keys(config.scopes),
    };
}

// The MCP server's own metadata (section 7): resource is its url, and the Company's issuer is the
// authorization server. Its tools need no account, so it lists no scopes.
export function buildMcpResourceMetadata(config: AppConfig, brand: Brand): Record<string, unknown> {
    return { resource: mcpUrl(brand), authorization_servers: [config.issuer], scopes_supported: MCP_SCOPES, bearer_methods_supported: ["header"] };
}
