// catalog: products and prices for each brand. Public data: no scope needed.
import type { FastifyInstance } from "fastify";
import { readSeed } from "../shared/seed.ts";
import { ServiceError, type RouteDeps } from "./kit.ts";

export type Product = {
    sku: string;
    brand: string;
    name: string;
    category: string;
    price: { amount: number; currency: string };
    sizes: string[];
    description: string;
};

export function catalogRoutes(app: FastifyInstance, _deps?: RouteDeps): () => void {
    let products: Product[] = [];
    const reset = () => {
        products = readSeed<Product[]>("catalog");
    };
    reset();

    app.get("/products", async (req) => {
        const q = String((req.query as { q?: string }).q ?? "").toLowerCase();
        // Search by name and category: a word in another product's description is not a match.
        return { products: products.filter((p) => p.brand === req.internal.brand && (!q || `${p.name} ${p.category}`.toLowerCase().includes(q))) };
    });

    app.get("/products/:sku", async (req) => {
        const { sku } = req.params as { sku: string };
        const p = products.find((x) => x.sku === sku && x.brand === req.internal.brand);
        if (!p) throw new ServiceError(404, "not_found", "product not found");
        return p;
    });
    return reset;
}
