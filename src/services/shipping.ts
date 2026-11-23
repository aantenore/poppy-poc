// shipping: fake carrier that issues return labels.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import type { RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

const LabelBody = z.object({ returnId: z.string().min(1), idempotencyKey: z.string().min(1) });

export function shippingRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let counter = 0;
    const keys = new IdempotencyStore();
    const reset = () => {
        counter = 0;
        keys.clear();
    };

    app.post("/labels", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(LabelBody, req.body);
        return keys.run(req.internal.accountId as string, body.idempotencyKey, body, () => {
            counter += 1;
            const labelId = `LBL-${counter}`;
            return { labelId, carrier: "Corriere Demo", trackingCode: `CD${String(counter).padStart(10, "0")}`, url: `/resi/${labelId}.pdf` };
        });
    });
    return reset;
}
