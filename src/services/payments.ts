// payments: fake payment provider adapter. Refunds are idempotent by key; a fault can delay the
// response of the next refund requests after the refund is already recorded (lost response).
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { PUBLIC_ROUTE, type RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody, requireAdmin } from "./util.ts";

type Refund = { refundId: string; status: "succeeded"; amount: number; currency: string };
type RefundRecord = Refund & { orderId: string; returnId: string; accountId: string; brand: string; idempotencyKey: string };

const RefundBody = z.object({
    orderId: z.string().min(1),
    returnId: z.string().min(1),
    amount: z.number().positive(),
    currency: z.string().length(3),
    idempotencyKey: z.string().min(1),
});
const FaultBody = z.object({ timeoutNext: z.number().int().nonnegative() });

export function paymentsRoutes(app: FastifyInstance, deps: RouteDeps): () => void {
    let refunds: RefundRecord[] = [];
    let counter = 0;
    let timeoutNext = 0;
    const keys = new IdempotencyStore();
    const reset = () => {
        refunds = [];
        counter = 0;
        timeoutNext = 0;
        keys.clear();
    };

    app.post("/refunds", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(RefundBody, req.body);
        const accountId = req.internal.accountId as string;
        const result = keys.run(accountId, body.idempotencyKey, body, (): Refund => {
            counter += 1;
            const rec: RefundRecord = {
                refundId: `RF-${counter}`,
                status: "succeeded",
                amount: body.amount,
                currency: body.currency,
                orderId: body.orderId,
                returnId: body.returnId,
                accountId,
                brand: req.internal.brand,
                idempotencyKey: body.idempotencyKey,
            };
            refunds.push(rec);
            return { refundId: rec.refundId, status: rec.status, amount: rec.amount, currency: rec.currency };
        });
        if (timeoutNext > 0) {
            timeoutNext -= 1;
            await sleep(deps.config.faults.payments.responseDelayMs);
        }
        return result;
    });

    app.post("/__faults", { config: PUBLIC_ROUTE }, async (req) => {
        requireAdmin(req, deps.adminToken);
        timeoutNext = parseBody(FaultBody, req.body).timeoutNext;
        return { timeoutNext };
    });

    app.get("/__refunds", { config: PUBLIC_ROUTE }, async (req) => {
        requireAdmin(req, deps.adminToken);
        return { refunds };
    });
    return reset;
}
