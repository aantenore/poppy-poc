// Discovery documents for one brand, generated from configuration (spec 3, 3.1, 3.2, section 7).
import type { AppConfig, Brand } from "../shared/config.ts";

export const OPENAPI_PATH = "/openapi.json";
export const API_BASE = "/api/v1";

export function scopeDescriptions(config: AppConfig): { scopes: Record<string, string>; hints: Record<string, unknown> } {
    const scopes: Record<string, string> = {};
    const hints: Record<string, unknown> = {};
    for (const [name, s] of Object.entries(config.scopes)) {
        scopes[name] = s.description;
        if (s.hints) hints[name] = s.hints; // 4.7: both fields in every entry
    }
    return { scopes, hints };
}

// One interface: the OpenAPI API with catalogue, cart and checkout, orders and returns.
export function buildPoppyJson(config: AppConfig, brand: Brand): Record<string, unknown> {
    const { scopes, hints } = scopeDescriptions(config);
    return {
        protocol_version: config.protocolVersion,
        organization: { name: brand.name, domain: brand.domain },
        auth: { issuer: config.issuer, scopes, scope_hints: hints },
        apis: [{ type: "openapi", url: `${brand.origin}${OPENAPI_PATH}`, description: "Catalogo e disponibilità, carrello e checkout, ordini e resi" }],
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
