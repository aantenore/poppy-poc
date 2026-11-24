// Entry point for an internal service, chosen by SERVICE.
import { HttpAudit, NoopAudit } from "../shared/audit.ts";
import { loadConfig } from "../shared/config.ts";
import { createLogger } from "../shared/log.ts";
import { catalogRoutes } from "./catalog.ts";
import { inventoryRoutes } from "./inventory.ts";
import { auditRoutes } from "./audit.ts";
import { buildService, type RouteFactory } from "./kit.ts";
import { ordersRoutes } from "./orders.ts";
import { paymentsRoutes } from "./payments.ts";
import { returnsRoutes } from "./returns.ts";
import { shippingRoutes } from "./shipping.ts";

const registry: Record<string, RouteFactory> = {
    catalog: catalogRoutes,
    inventory: inventoryRoutes,
    orders: ordersRoutes,
    returns: returnsRoutes,
    payments: paymentsRoutes,
    shipping: shippingRoutes,
    audit: auditRoutes,
};

const name = process.env.SERVICE ?? "";
const routes = registry[name];
if (!routes) throw new Error(`Unknown SERVICE "${name}"`);
const config = loadConfig();
const adminToken = process.env.ADMIN_TOKEN;
// The collector never sends events to itself.
const audit = adminToken && name !== "audit" ? new HttpAudit(config.internal.services.audit, name, adminToken) : new NoopAudit();
let reset = () => {};
const app = buildService({
    name,
    gatewayJwks: config.internal.gatewayJwks,
    adminToken,
    logger: createLogger(name),
    audit,
    authenticate: name !== "audit",
    reset: () => reset(),
});
reset = routes(app, { config, audit, adminToken });
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });
