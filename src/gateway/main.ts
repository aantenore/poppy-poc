// Gateway entry point for the brand named by BRAND_ID.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { brandById, loadConfig } from "../shared/config.ts";
import { ClientRegistry } from "../shared/client-metadata.ts";
import { createLogger } from "../shared/log.ts";
import { JtiCache, SessionVerifier } from "../shared/session-verify.ts";
import { InternalTokenSigner } from "../shared/internal-auth.ts";
import { HttpAudit, NoopAudit } from "../shared/audit.ts";
import { buildGateway, type FeedbackReport } from "./app.ts";
import { SessionStore } from "./session-store.ts";
import { HttpIntrospector } from "./tokens.ts";
import { HttpServices } from "./services.ts";

const config = loadConfig();
const brand = brandById(config, process.env.BRAND_ID ?? "");
const component = `gateway-${brand.id}`;
const logger = createLogger(component);
const secret = process.env.GATEWAY_CLIENT_SECRET;
const adminToken = process.env.ADMIN_TOKEN;
if (!secret) throw new Error("GATEWAY_CLIENT_SECRET is required");
const audit = adminToken ? new HttpAudit(config.internal.services.audit, component, adminToken) : new NoopAudit();

// Blocklist by client_id, kept by the login server's administration (4.1). Cached briefly.
let blocked = { set: new Set(config.clients.blocked), at: 0 };
async function isBlocked(clientId: string): Promise<boolean> {
    if (Date.now() - blocked.at > 1000) {
        try {
            const res = await fetch(`${config.internal.services["login-admin"]}/internal/blocked`, { signal: AbortSignal.timeout(1000) });
            const body = (await res.json()) as { blocked: string[] };
            blocked = { set: new Set(body.blocked), at: Date.now() };
        } catch {
            // Keep the last known list.
        }
    }
    return blocked.set.has(clientId);
}

const registry = new ClientRegistry({ ...config.fetch, allowPrivateHosts: config.allowPrivateHosts });
const jtis = new JtiCache();
const verifier = new SessionVerifier({
    identifier: config.issuer,
    servedVersions: [config.protocolVersion],
    iatWindowSeconds: config.session.iatWindowSeconds,
    maxDelegationSeconds: config.session.maxDelegationSeconds,
    resolveClient: (id, opts) => registry.resolve(id, opts),
    isBlocked,
    rememberJti: (k, ttl) => jtis.remember(k, ttl),
});
const introspector = new HttpIntrospector({
    endpoint: `${config.issuer}/token/introspection`,
    clientId: "aurora-gateway",
    clientSecret: secret,
    cacheSeconds: config.tokens.introspectionCacheSeconds,
});
const sessions = new SessionStore({
    idleSeconds: config.session.sessionIdleSeconds,
    endedMemorySeconds: config.session.endedSessionMemorySeconds,
});
const feedback: FeedbackReport[] = [];
const signer = await InternalTokenSigner.create(component, config.internal.tokenSeconds);
const services = new HttpServices(config.internal.services, signer, config.internal.requestTimeoutMs, audit);

const app = buildGateway({ config, brand, verifier, introspector, sessions, services, isBlocked, feedback, audit, logger });
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });

// Internal network only (not routed by the edge): the key set services use to verify the internal
// context this gateway signs, plus administration for the demo.
const json = (res: import("node:http").ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/internal/jwks") return json(res, 200, signer.jwks());
    const t = req.headers["x-admin-token"];
    if (!adminToken || typeof t !== "string" || t.length !== adminToken.length || !timingSafeEqual(Buffer.from(t), Buffer.from(adminToken)))
        return json(res, 401, { error: "unauthorized" });
    if (path === "/internal/admin/sessions") {
        return json(res, 200, {
            sessions: sessions.list().map((s) => ({ ...s, createdAt: new Date(s.createdAt).toISOString(), lastSeenAt: new Date(s.lastSeenAt).toISOString() })),
        });
    }
    if (path === "/internal/admin/feedback") return json(res, 200, { feedback });
    if (path === "/__reset" && req.method === "POST") {
        sessions.clear();
        jtis.clear();
        registry.clear();
        introspector.clear();
        feedback.length = 0;
        app.resetAll();
        blocked.at = 0;
        return json(res, 200, { reset: component });
    }
    return json(res, 404, { error: "not_found" });
}).listen(Number(process.env.INTERNAL_PORT ?? 3001), "0.0.0.0");
