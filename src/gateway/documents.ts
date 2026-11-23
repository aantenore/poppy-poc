// Discovery documents for one brand, generated from configuration (spec 3, 3.1, 3.2, section 7).
import type { AppConfig, Brand } from "../shared/config.ts";

export const MCP_PATH = "/mcp";
export const OPENAPI_PATH = "/openapi.json";
export const API_BASE = "/api/v1";
export const TASKS_PATH = "/poppy/tasks";
export const FEEDBACK_PATH = "/poppy/feedback";
export const CONVERSATIONS_PATH = "/poppy/conversations";
export const BROWSER_SESSION_PATH = "/poppy/browser-session";

export const mcpUrl = (brand: Brand) => `${brand.origin}${MCP_PATH}`;
// RFC 9728 3.1: the well-known segment goes between the host and the resource's path.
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

export function buildPoppyJson(config: AppConfig, brand: Brand): Record<string, unknown> {
    const { scopes, hints } = scopeDescriptions(config);
    const doc: Record<string, unknown> = {
        protocol_version: config.protocolVersion,
        organization: { name: brand.name, domain: brand.domain },
        auth: { issuer: config.issuer, scopes, scope_hints: hints },
    };
    // List only interfaces that work (kit, foundation milestone).
    const apis: Record<string, string>[] = [];
    if (brand.interfaces.includes("openapi"))
        apis.push({ type: "openapi", url: `${brand.origin}${OPENAPI_PATH}`, description: "Catalogo, disponibilità nei magazzini e nei negozi" });
    if (brand.interfaces.includes("mcp"))
        apis.push({ type: "mcp", url: mcpUrl(brand), description: "Ricerca prodotti e disponibilità per taglia" });
    if (apis.length) doc.apis = apis;
    if (brand.interfaces.includes("conversations"))
        doc.agent = {
            protocols: [{ type: "poppy", endpoint: `${brand.origin}${CONVERSATIONS_PATH}`, description: "Disponibilità, ordini e resi; su richiesta passa a un operatore del servizio clienti" }],
        };
    // The website exists from the start; browser join comes with the "web" interface (section 6).
    doc.web = brand.interfaces.includes("web") ? { browser_session_endpoint: `${brand.origin}${BROWSER_SESSION_PATH}` } : {};
    if (brand.interfaces.includes("tasks")) doc.tasks = { endpoint: `${brand.origin}${TASKS_PATH}` };
    return doc;
}

export function buildProtectedResourceMetadata(config: AppConfig, brand: Brand): Record<string, unknown> {
    return {
        resource: brand.origin, // 3.2: exactly https://{organization.domain}
        authorization_servers: [config.issuer],
        scopes_supported: Object.keys(config.scopes),
    };
}

// The MCP server accepts only tokens issued for its url (section 7, 4.5).
export function buildMcpResourceMetadata(config: AppConfig, brand: Brand, scopes: string[]): Record<string, unknown> {
    return {
        resource: mcpUrl(brand),
        authorization_servers: [config.issuer],
        scopes_supported: scopes,
        bearer_methods_supported: ["header"],
    };
}
