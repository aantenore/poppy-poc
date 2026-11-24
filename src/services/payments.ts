// payments: fake payment provider adapter. Refunds and charges are idempotent by key. Charges are
// simulated: they use the method saved on the account, no card data.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import type { RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

type Refund = { refundId: string; status: "succeeded"; amount: number; currency: string };

const RefundBody = z.object({
    orderId: z.string().min(1),
    returnId: z.string().min(1),
    amount: z.number().positive(),
    currency: z.string().length(3),
    idempotencyKey: z.string().min(1),
});
type Charge = { chargeId: string; status: "succeeded"; amount: number; currency: string; simulated: true };
const ChargeBody = z.object({
    amount: z.number().positive(),
    currency: z.string().length(3),
    idempotencyKey: z.string().min(1),
});

export function paymentsRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let counter = 0;
    let charges = 0;
    const keys = new IdempotencyStore();
    const chargeKeys = new IdempotencyStore();
    const reset = () => {
        counter = 0;
        charges = 0;
        keys.clear();
        chargeKeys.clear();
    };

    // Checkout: charges the method saved on the account (simulated). Same key, one charge.
    app.post("/charges", async (req) => {
        requireScope(req.internal, "orders:create");
        const body = parseBody(ChargeBody, req.body);
        return chargeKeys.run(req.internal.accountId as string, body.idempotencyKey, body, (): Charge => {
            charges += 1;
            return { chargeId: `CH-${charges}`, status: "succeeded", amount: body.amount, currency: body.currency, simulated: true };
        });
    });

    app.post("/refunds", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(RefundBody, req.body);
        return keys.run(req.internal.accountId as string, body.idempotencyKey, body, (): Refund => {
            counter += 1;
            return { refundId: `RF-${counter}`, status: "succeeded", amount: body.amount, currency: body.currency };
        });
    });
    return reset;
}
