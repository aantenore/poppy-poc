// returns: return requests and their progress (refund, label, loyalty adjustment, restock).
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { ServiceError, type RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

type ReturnRecord = {
    returnId: string;
    orderId: string;
    itemId: string;
    reason: string;
    status: string;
    createdAt: string;
    refundId?: string;
    labelId?: string;
    loyaltyAdjustmentId?: string;
    restocked?: boolean;
};
type Stored = ReturnRecord & { accountId: string; brand: string };

const CreateBody = z.object({
    orderId: z.string().min(1),
    itemId: z.string().min(1),
    reason: z.string().min(1),
    idempotencyKey: z.string().min(1),
});
const PatchBody = z
    .object({
        status: z.string().min(1),
        refundId: z.string().min(1),
        labelId: z.string().min(1),
        loyaltyAdjustmentId: z.string().min(1),
        restocked: z.boolean(),
    })
    .partial()
    .strict();

const publicView = ({ accountId: _a, brand: _b, ...r }: Stored): ReturnRecord => r;

export function returnsRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let records: Stored[] = [];
    let counter = 0;
    const keys = new IdempotencyStore();
    const reset = () => {
        records = [];
        counter = 0;
        keys.clear();
    };

    app.post("/returns", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(CreateBody, req.body);
        const accountId = req.internal.accountId as string;
        return keys.run(accountId, body.idempotencyKey, body, () => {
            counter += 1;
            const rec: Stored = {
                returnId: `RET-${counter}`,
                orderId: body.orderId,
                itemId: body.itemId,
                reason: body.reason,
                status: "requested",
                createdAt: new Date().toISOString(),
                accountId,
                brand: req.internal.brand,
            };
            records.push(rec);
            return publicView(rec);
        });
    });

    app.patch("/returns/:id", async (req) => {
        requireScope(req.internal, "returns:create");
        const patch = parseBody(PatchBody, req.body);
        const rec = records.find((r) => r.returnId === (req.params as { id: string }).id && r.accountId === req.internal.accountId && r.brand === req.internal.brand);
        if (!rec) throw new ServiceError(404, "not_found", "return not found");
        Object.assign(rec, patch);
        return publicView(rec);
    });

    app.get("/returns", async (req) => {
        requireScope(req.internal, "orders:read");
        return { returns: records.filter((r) => r.accountId === req.internal.accountId && r.brand === req.internal.brand).map(publicView) };
    });
    return reset;
}
