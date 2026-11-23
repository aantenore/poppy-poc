// S2 Anonimo utile: same data through OpenAPI and MCP without signing in, then excluded tasks and
// feedback (sections 7 and 9).
import { discover } from "../discovery.ts";
import { CompanySession, McpClient } from "../poppy-client.ts";
import type { Scenario } from "./types.ts";

const SKU = "OUT-JKT-STORM";
const SIZE = "M";

export const s2: Scenario = {
    id: "S2",
    title: "Anonimo utile",
    priority: "SHOULD",
    summary: "Disponibilità di una taglia via OpenAPI e via MCP senza login; compito escluso e feedback.",
    async run(ctx) {
        const http = ctx.http(ctx.agent);
        const company = await discover(http, ctx.brand("aurora-outdoor").domain);
        const session = new CompanySession(ctx.agent, company, http);
        const apis = (company.document.apis ?? []) as { type: string; url: string }[];
        const openapi = apis.find((a) => a.type === "openapi");
        const mcp = apis.find((a) => a.type === "mcp");
        if (!openapi || !mcp) throw new Error("the brand lists no OpenAPI or MCP API");

        const desc = await session.send("GET", openapi.url, { withoutSession: true });
        const server = ((desc.json as { servers?: { url: string }[] })?.servers ?? [])[0]?.url;
        const viaApi = await session.send("GET", `${server}/products/${SKU}/availability?size=${SIZE}`);
        ctx.check("Disponibilità via OpenAPI, senza login", viaApi.status === 200, summarize(viaApi.json));

        const client = new McpClient(session, mcp.url);
        const init = await client.initialize();
        const { res, result } = await client.callTool("check_availability", { sku: SKU, size: SIZE });
        ctx.check("Disponibilità via MCP, senza login", init.status === 200 && res.status === 200, summarize(result));
        ctx.check("Stesso dato sui due canali", JSON.stringify(result) === JSON.stringify(viaApi.json), "OpenAPI e MCP leggono lo stesso servizio inventory");

        const tasksUrl = company.document.tasks?.endpoint as string | undefined;
        if (!tasksUrl) throw new Error("no tasks.endpoint");
        const tasks = await session.send("GET", tasksUrl, { signedIn: false });
        const body = tasks.json as { excluded_tasks?: { task: string; alternative?: unknown }[]; feedback?: { endpoint: string } };
        const giftCard = body.excluded_tasks?.find((t) => /gift card/i.test(t.task));
        ctx.check(
            "Il negozio dichiara cosa non fa",
            tasks.status === 200 && giftCard !== undefined && giftCard.alternative !== undefined,
            giftCard ? `"${giftCard.task}" escluso, con alternativa` : "compito non trovato",
        );

        // 9.3: report a task that couldn't be done, not one the Company already lists as excluded.
        const fb = body.feedback?.endpoint;
        if (!fb) throw new Error("no feedback endpoint");
        const report = await session.send("POST", fb, {
            signedIn: false,
            json: {
                task: "Prenotare una prova in negozio",
                description: "L'utente voleva provare una giacca in negozio prima di comprarla. Né l'API né il server MCP permettono di prenotare una prova.",
            },
        });
        ctx.check("Feedback inviato al negozio", report.status === 202, `HTTP ${report.status}`);
    },
};

function summarize(v: unknown): string {
    const a = v as { locations?: { name: string; quantity: number }[] } | undefined;
    if (!a?.locations) return JSON.stringify(v)?.slice(0, 200) ?? "nessun dato";
    return a.locations.map((l) => `${l.name}: ${l.quantity}`).join(", ");
}
