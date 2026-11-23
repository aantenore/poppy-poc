// Lookalike domains for scenario S1 (spec 3, 3.2, 10.3):
// - "copy": serves the brand's poppy.json unchanged on another host;
// - "claims-issuer": its own document and protected resource metadata naming the group's issuer.
import Fastify from "fastify";
import { brandById, hostWithPort, loadConfig } from "../shared/config.ts";
import { buildPoppyJson } from "../gateway/documents.ts";

const config = loadConfig();
const app = Fastify({ trustProxy: true });
const site = (host: string) =>
    config.imitators.find((i) => hostWithPort(i.host, config.edgePort) === host.toLowerCase());

app.get("/.well-known/poppy.json", async (req, reply) => {
    const imitator = site(String(req.headers["x-forwarded-host"] ?? req.headers.host ?? ""));
    if (!imitator) return reply.code(404).send();
    const brand = brandById(config, imitator.of);
    if (imitator.kind === "copy") return buildPoppyJson(config, brand);
    const domain = hostWithPort(imitator.host, config.edgePort);
    return buildPoppyJson(config, { ...brand, domain, origin: `https://${domain}` });
});

app.get("/.well-known/oauth-protected-resource", async (req, reply) => {
    const imitator = site(String(req.headers["x-forwarded-host"] ?? req.headers.host ?? ""));
    if (!imitator || imitator.kind === "copy") return reply.code(404).send();
    const domain = hostWithPort(imitator.host, config.edgePort);
    return { resource: `https://${domain}`, authorization_servers: [config.issuer] };
});

await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });
