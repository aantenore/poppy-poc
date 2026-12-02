// shipping: fake carrier that issues return labels and shows them.
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { ServiceError, type RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

const LabelBody = z.object({ returnId: z.string().min(1), orderId: z.string().min(1), item: z.string().min(1), idempotencyKey: z.string().min(1) });
// `token`: the label's address. Random (128 bits), so a link can't be guessed from another one;
// labelId and trackingCode are the carrier's own numbers, printed on the label.
type Label = { labelId: string; token: string; carrier: string; trackingCode: string; url: string; returnId: string; orderId: string; item: string; createdAt: string };

export function shippingRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let counter = 0;
    let labels: Label[] = [];
    const keys = new IdempotencyStore();
    const reset = () => {
        counter = 0;
        labels = [];
        keys.clear();
    };

    app.post("/labels", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(LabelBody, req.body);
        return keys.run(req.internal.accountId as string, body.idempotencyKey, body, () => {
            counter += 1;
            const labelId = `LBL-${counter}`;
            const token = randomBytes(16).toString("base64url");
            const label: Label = { labelId, token, carrier: "Demo Carrier", trackingCode: `CD${String(counter).padStart(10, "0")}`, url: `/labels/${token}`, returnId: body.returnId, orderId: body.orderId, item: body.item, createdAt: new Date().toISOString() };
            labels.push(label);
            return { labelId, carrier: label.carrier, trackingCode: label.trackingCode, url: label.url };
        });
    });

    // The label Marta prints, by its token: what goes in the parcel, no personal data.
    app.get("/labels/:token", async (req) => {
        const token = (req.params as { token: string }).token;
        const label = labels.find((l) => l.token === token);
        if (!label) throw new ServiceError(404, "not_found", "label not found");
        const { token: _t, ...shown } = label;
        return shown;
    });
    return reset;
}
