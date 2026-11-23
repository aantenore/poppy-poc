// inventory: stock in the central warehouse and in stores. Public data: no scope needed.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireScope } from "../shared/internal-auth.ts";
import { readSeed } from "../shared/seed.ts";
import type { RouteDeps } from "./kit.ts";
import { IdempotencyStore, parseBody } from "./util.ts";

type Location = { id: string; name: string; type: "warehouse" | "store" };
type Stock = { sku: string; size: string; location: string; quantity: number };
type Inventory = { locations: Location[]; stock: Stock[] };

const RestockBody = z.object({
    sku: z.string().min(1),
    size: z.string().min(1),
    location: z.string().min(1),
    quantity: z.number().int().positive(),
    idempotencyKey: z.string().min(1),
});

export function inventoryRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let data: Inventory = { locations: [], stock: [] };
    const restocks = new IdempotencyStore();
    const reset = () => {
        data = readSeed<Inventory>("inventory");
        restocks.clear();
    };
    reset();

    app.get("/availability/:sku", async (req) => {
        const { sku } = req.params as { sku: string };
        const size = (req.query as { size?: string }).size;
        const rows = data.stock.filter((s) => s.sku === sku && (!size || s.size === size));
        return {
            sku,
            size: size ?? null,
            locations: data.locations.map((l) => ({
                id: l.id,
                name: l.name,
                type: l.type,
                quantity: rows.filter((r) => r.location === l.id).reduce((n, r) => n + r.quantity, 0),
            })),
        };
    });

    // Used by returns: put an item back in stock. Same key, same response, no double increment.
    app.post("/restock", async (req) => {
        requireScope(req.internal, "returns:create");
        const body = parseBody(RestockBody, req.body);
        return restocks.run(req.internal.accountId ?? "", body.idempotencyKey, body, () => {
            const { sku, size, location, quantity } = body;
            const row = data.stock.find((s) => s.sku === sku && s.size === size && s.location === location);
            if (row) row.quantity += quantity;
            else data.stock.push({ sku, size, location, quantity });
            return { ok: true };
        });
    });
    return reset;
}
