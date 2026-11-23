// Helpers shared by the internal services: body validation, idempotency, admin check.
import { timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { ServiceError } from "./kit.ts";

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
    const r = schema.safeParse(body ?? {});
    if (!r.success) throw new ServiceError(400, "invalid_request", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    return r.data;
}

// Admin endpoints are not reachable with a service token: they need the shared admin token.
export function requireAdmin(req: FastifyRequest, adminToken: string | undefined): void {
    const given = Buffer.from(String(req.headers["x-admin-token"] ?? ""));
    const expected = Buffer.from(adminToken ?? "");
    if (!adminToken || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        throw new ServiceError(401, "unauthorized", "admin token required");
    }
}

// Same key and same body: the stored response. Same key and a different body: 409.
export class IdempotencyStore {
    private entries = new Map<string, { fingerprint: string; response: unknown }>();

    run<T>(scope: string, key: string, body: unknown, produce: () => T): T {
        const id = `${scope}\u0000${key}`;
        const fingerprint = JSON.stringify(body);
        const hit = this.entries.get(id);
        if (hit) {
            if (hit.fingerprint !== fingerprint) throw new ServiceError(409, "idempotency_key_conflict", "idempotency key reused with a different body");
            return structuredClone(hit.response) as T;
        }
        const response = produce();
        this.entries.set(id, { fingerprint, response: structuredClone(response) });
        return response;
    }

    clear(): void {
        this.entries.clear();
    }
}
