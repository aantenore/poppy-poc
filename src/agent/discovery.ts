// Discovering a Company and deciding whether to trust its document (spec 3, 3.1, 3.2, 3.4).
import type { AgentHttp } from "./http.ts";

export class DiscoveryError extends Error {
    readonly check: string;
    constructor(check: string, message: string) {
        super(message);
        this.check = check;
    }
}

export type Company = {
    domain: string; // organization.domain, the host that served the document
    origin: string;
    document: Record<string, any>;
    identifier: string; // issuer, or https://{domain} without one (3.2)
    issuer: string | undefined;
    asMetadata: Record<string, any> | undefined;
};

const IMPLEMENTED = "1.0";

function compatible(v: unknown): boolean {
    if (typeof v !== "string") return false;
    const [maj] = v.split(".");
    return maj === IMPLEMENTED.split(".")[0];
}

export async function discover(http: AgentHttp, domain: string): Promise<Company> {
    // Section 3: follow HTTPS redirects; use the document only at the exact well-known path.
    let url = `https://${domain}/.well-known/poppy.json`;
    let res = await http.send("GET", url);
    for (let i = 0; i < 5 && res.status >= 300 && res.status < 400; i++) {
        const next = new URL(res.headers.location ?? "", url);
        if (next.protocol !== "https:") throw new DiscoveryError("redirect", "redirect to a non-HTTPS URL");
        url = next.href;
        res = await http.send("GET", url);
    }
    if (res.status !== 200 || !res.json || typeof res.json !== "object") throw new DiscoveryError("document", `poppy.json not available (HTTP ${res.status})`);
    const final = new URL(url);
    if (final.pathname !== "/.well-known/poppy.json" || final.search) throw new DiscoveryError("path", "the document isn't at the well-known path");
    const doc = res.json as Record<string, any>;
    if (!compatible(doc.protocol_version)) throw new DiscoveryError("version", `incompatible protocol_version ${doc.protocol_version}`);

    // 3, check 1: organization.domain is the host that served the document.
    const servedHost = final.host.toLowerCase();
    if (typeof doc.organization?.domain !== "string" || doc.organization.domain.toLowerCase() !== servedHost)
        throw new DiscoveryError(
            "domain",
            `organization.domain "${doc.organization?.domain}" is not the host that served the document (${servedHost})`,
        );
    const origin = `https://${servedHost}`;

    // 3.2: the issuer comes from the domain's protected resource metadata.
    const prm = await http.send("GET", `${origin}/.well-known/oauth-protected-resource`);
    let issuer: string | undefined;
    if (prm.status === 404) {
        if (doc.auth?.issuer) throw new DiscoveryError("issuer", "auth.issuer is set but there is no protected resource metadata");
    } else if (prm.status === 200 && prm.json && typeof prm.json === "object") {
        const m = prm.json as Record<string, any>;
        if (m.resource !== origin) throw new DiscoveryError("issuer", `protected resource metadata resource "${m.resource}" is not ${origin}`);
        const servers: string[] = Array.isArray(m.authorization_servers) ? m.authorization_servers : [];
        if (servers.length === 1) {
            issuer = servers[0];
            if (doc.auth?.issuer !== undefined && doc.auth.issuer !== issuer) throw new DiscoveryError("issuer", "auth.issuer doesn't name the authorization server");
        } else if (servers.length > 1) {
            if (!servers.includes(doc.auth?.issuer)) throw new DiscoveryError("issuer", "auth.issuer must name one of several authorization servers");
            issuer = doc.auth.issuer;
        }
    } else {
        // 3.2: no fallback to the domain after an error.
        throw new DiscoveryError("issuer", `protected resource metadata unavailable (HTTP ${prm.status})`);
    }

    let asMetadata: Record<string, any> | undefined;
    if (issuer) {
        const iu = new URL(issuer);
        const path = iu.pathname === "/" ? "" : iu.pathname;
        const meta = await http.send("GET", `${iu.origin}/.well-known/oauth-authorization-server${path}`);
        if (meta.status !== 200 || !meta.json) throw new DiscoveryError("issuer", `issuer metadata unavailable (HTTP ${meta.status})`);
        asMetadata = meta.json as Record<string, any>;
        // 3.2: issuer matches character for character, and it lists this domain.
        if (asMetadata.issuer !== issuer) throw new DiscoveryError("issuer", "the issuer's metadata names another issuer");
        const listed: string[] = Array.isArray(asMetadata.protected_resources) ? asMetadata.protected_resources : [];
        const normalize = (u: string) => {
            try {
                const x = new URL(u);
                return `${x.protocol}//${x.host.toLowerCase()}${x.pathname === "/" ? "" : x.pathname}`;
            } catch {
                return u;
            }
        };
        if (!listed.map(normalize).includes(origin))
            throw new DiscoveryError("issuer", `the issuer ${issuer} does not list ${origin} in protected_resources: the domain cannot use it`);
    }
    return { domain: servedHost, origin, document: doc, identifier: issuer ?? origin, issuer, asMetadata };
}
