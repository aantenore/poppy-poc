// Product photos: part of the shop's data (data/seed/images), served by the gateway on the shop's
// own origin. Products, cart lines and order items carry them as absolute URLs on that origin.
import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { Brand } from "../shared/config.ts";
import { HttpError } from "./app.ts";

const FILE = /^[a-z0-9-]{1,64}\.(jpg|png|webp)$/;
const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const dir = () => (process.env.SEED_DIR ?? new URL("../../data/seed/", import.meta.url).pathname).replace(/\/?$/, "/") + "images/";

// "images/storm.jpg" from the catalog → https://{domain}/images/storm.jpg; anything else is dropped.
export function imageUrl(brand: Brand, path: unknown): string | undefined {
    if (typeof path !== "string" || !path.startsWith("images/")) return undefined;
    const file = path.slice("images/".length);
    return FILE.test(file) ? `${brand.origin}/images/${file}` : undefined;
}

// The same object with `image` as an absolute URL (or without it).
export function withImage<T extends { image?: unknown }>(brand: Brand, item: T): Omit<T, "image"> & { image?: string } {
    const { image, ...rest } = item;
    const url = imageUrl(brand, image);
    return url ? { ...rest, image: url } : rest;
}

export function imageRoutes(app: FastifyInstance): void {
    app.get("/images/:file", async (req, reply) => {
        const { file } = req.params as { file: string };
        if (!FILE.test(file)) throw new HttpError(404, { error: "not_found" });
        const body = await readFile(dir() + file).catch(() => undefined);
        if (!body) throw new HttpError(404, { error: "not_found" });
        return reply.header("cache-control", "public, max-age=3600").header("x-content-type-options", "nosniff").type(TYPES[file.split(".").pop()!]).send(body);
    });
}
