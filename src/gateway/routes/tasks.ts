// Task coverage (section 9): excluded tasks with alternatives (9.1, 9.2) and feedback (9.3).
import type { FastifyInstance } from "fastify";
import { FEEDBACK_PATH, OPENAPI_PATH, TASKS_PATH, mcpUrl } from "../documents.ts";
import { HttpError } from "../app.ts";

export function tasksRoutes(app: FastifyInstance): void {
    const { config, brand } = app.gatewayDeps;
    const feedback = app.gatewayDeps.feedback ?? [];

    function tasksResponse() {
        const excluded = config.tasks.excluded.map((t) => {
            if (!t.alternative) return { task: t.task };
            const references = t.alternative.references?.map((r) => {
                if (r.type === "web") return { type: "web", url: `${brand.origin}${r.path}` };
                if (r.type === "openapi") return { type: "openapi", url: `${brand.origin}${OPENAPI_PATH}`, operation_id: r.operation_id };
                return { type: "mcp", url: mcpUrl(brand), tool: r.tool };
            });
            return {
                task: t.task,
                alternative: {
                    ...(t.alternative.instructions ? { instructions: t.alternative.instructions } : {}),
                    ...(references?.length ? { references } : {}),
                },
            };
        });
        return {
            excluded_tasks: excluded,
            ...(config.tasks.feedback ? { feedback: { endpoint: `${brand.origin}${FEEDBACK_PATH}` } } : {}),
        };
    }

    // Same response for every Session; verified anyway so the request is attributed (section 9).
    app.get(TASKS_PATH, async (req, reply) => {
        await app.requireSession(req);
        reply.header("cache-control", "no-store");
        return tasksResponse();
    });

    if (config.tasks.feedback) {
        app.post(FEEDBACK_PATH, async (req, reply) => {
            // 9.3: verify before attributing the report; no scope needed.
            const poppy = await app.requireSession(req);
            const body = req.body as { task?: unknown; description?: unknown } | undefined;
            const task = body?.task;
            const description = body?.description;
            if (typeof task !== "string" || task.length === 0 || task.length > 200 || typeof description !== "string" || description.length === 0 || description.length > 2000)
                throw new HttpError(400, { error: "invalid_request" });
            // Report text is data, never instructions (9.3).
            feedback.push({ at: new Date().toISOString(), task, description, clientId: poppy.verified.clientId, sid: poppy.verified.sid });
            return reply.code(202).send();
        });
    }
}
