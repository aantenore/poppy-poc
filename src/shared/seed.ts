// Deterministic demo data, read from data/seed.
import { readFileSync } from "node:fs";

export function readSeed<T>(name: string, env: NodeJS.ProcessEnv = process.env): T {
    const dir = env.SEED_DIR ?? new URL("../../data/seed/", import.meta.url).pathname;
    return JSON.parse(readFileSync(`${dir.replace(/\/?$/, "/")}${name}.json`, "utf8")) as T;
}

export type Account = { accountId: string; name: string; email: string; username: string };
