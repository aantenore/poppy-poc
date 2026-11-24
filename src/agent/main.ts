// The demo's Personal Agent and its chat.
// Public side (behind the edge): the agent's client metadata document and key set (4.1).
// Control side (published on localhost only): the chat API and live stream used by the panel.
import Fastify from "fastify";
import { hostWithPort, loadConfig } from "../shared/config.ts";
import { createLogger } from "../shared/log.ts";
import { AgentIdentity } from "./identity.ts";
import { Environment } from "./environment.ts";
import { HttpAdmin } from "./admin.ts";
import { buildControl } from "./control.ts";
import { HttpAudit } from "../shared/audit.ts";
import { readSeed, type Account } from "../shared/seed.ts";

const config = loadConfig();
const log = createLogger("agents");

const agents: Record<string, AgentIdentity> = {};
const byHost = new Map<string, AgentIdentity>();
for (const a of config.agents) {
    const host = hostWithPort(a.host, config.edgePort);
    const identity = await AgentIdentity.create({ id: a.id, name: a.name, origin: `https://${host}`, delegationSeconds: a.delegationSeconds });
    agents[a.id] = identity;
    byHost.set(host, identity);
}

const labels = new Map<string, string>();
labels.set(new URL(config.issuer).host, "Server di login");
for (const b of config.brandsResolved) labels.set(b.domain, `Gateway ${b.name}`);
for (const a of Object.values(agents)) labels.set(new URL(a.origin).host, a.name);

const adminToken = process.env.ADMIN_TOKEN;
const userPassword = process.env.DEMO_USER_PASSWORD;
if (!adminToken || !userPassword) throw new Error("ADMIN_TOKEN and DEMO_USER_PASSWORD are required");
const admin = new HttpAdmin(config, adminToken);
const userName = readSeed<Account[]>("accounts")[0]?.username;
if (!userName) throw new Error("the seed has no account for Marta");
const env = new Environment(config, agents, labels, admin, userName, userPassword);

const publicApp = Fastify({ trustProxy: true });
publicApp.get("/agent.json", async (req, reply) => {
    const id = byHost.get(String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").toLowerCase());
    if (!id) return reply.code(404).send();
    return reply.header("cache-control", "max-age=300").send(id.metadata());
});
publicApp.get("/jwks.json", async (req, reply) => {
    const id = byHost.get(String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").toLowerCase());
    if (!id) return reply.code(404).send();
    return reply.header("cache-control", "max-age=300").send(id.jwks());
});
await publicApp.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });

const control = buildControl({
    config,
    env,
    adminToken,
    chatAudit: new HttpAudit(config.internal.services.audit, "agent-chat", adminToken),
    // Read once from the environment; never logged or sent anywhere but the model API header.
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
    anthropicWorkspaceId: process.env.ANTHROPIC_WORKSPACE_ID || undefined,
});
await control.listen({ host: "0.0.0.0", port: Number(process.env.CONTROL_PORT ?? 8088) });
log.info("agents ready");
