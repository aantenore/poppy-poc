// loyalty: points balance per account and brand.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { readSeed } from "../shared/seed.ts";
import type { RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

type Balance = { accountId: string; brand: string; balance: number };

const AdjustBody = z.object({
    orderId: z.string().min(1),
    returnId: z.string().min(1),
    points: z.number().int().negative(),
    idempotencyKey: z.string().min(1),
});

export function loyaltyRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let balances: Balance[] = [];
    let counter = 0;
    const keys = new IdempotencyStore();
    const reset = () => {
        balances = readSeed<{ balances: Balance[] }>("loyalty").balances;
        counter = 0;
        keys.clear();
    };
    reset();

    app.get("/points", async (req) => {
        requireScope(req.internal, "loyalty:read");
        const row = balances.find((b) => b.accountId === req.internal.accountId && b.brand === req.internal.brand);
        return { balance: row?.balance ?? 0, currency: "punti" };
    });

    app.post("/adjust", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(AdjustBody, req.body);
        const accountId = req.internal.accountId as string;
        return keys.run(accountId, body.idempotencyKey, body, () => {
            let row = balances.find((b) => b.accountId === accountId && b.brand === req.internal.brand);
            if (!row) {
                row = { accountId, brand: req.internal.brand, balance: 0 };
                balances.push(row);
            }
            row.balance += body.points;
            counter += 1;
            return { adjustmentId: `ADJ-${counter}`, balance: row.balance };
        });
    });
    return reset;
}
