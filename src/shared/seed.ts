// Deterministic demo data, read from data/seed.
import { readFileSync } from "node:fs";

export function readSeed<T>(name: string, env: NodeJS.ProcessEnv = process.env): T {
    const dir = env.SEED_DIR ?? new URL("../../data/seed/", import.meta.url).pathname;
    return JSON.parse(readFileSync(`${dir.replace(/\/?$/, "/")}${name}.json`, "utf8")) as T;
}

// `checkout`: what the shop has on file for a purchase (demo data; the payment is simulated).
export type Account = { accountId: string; name: string; email: string; username: string; checkout?: { shippingAddress: string; paymentMethod: string } };
