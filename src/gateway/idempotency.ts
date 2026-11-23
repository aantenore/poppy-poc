// Idempotency-Key for API writes (draft-ietf-httpapi-idempotency-key-header, cited in spec 11):
// the same key with the same body returns the first response; with another body, 422.
import { createHash } from "node:crypto";
import { HttpError } from "./app.ts";

type Entry = { fingerprint: string; status: number; body: unknown; expiresAt: number; pending?: Promise<void> };

export class IdempotencyKeys {
    private entries = new Map<string, Entry>();
    private ttlMs: number;

    constructor(ttlSeconds: number) {
        this.ttlMs = ttlSeconds * 1000;
    }

    async run(scope: string, key: string | undefined, body: unknown, fn: () => Promise<{ status: number; body: unknown; keep?: boolean }>): Promise<{ status: number; body: unknown; replayed: boolean }> {
        if (!key) throw new HttpError(400, { error: "idempotency_key_missing", error_description: "Idempotency-Key header is required" });
        if (key.length > 255) throw new HttpError(400, { error: "invalid_request" });
        const id = `${scope}\n${key}`;
        const fingerprint = createHash("sha256").update(JSON.stringify(body ?? null)).digest("base64url");
        const existing = this.entries.get(id);
        if (existing && existing.expiresAt > Date.now()) {
            if (existing.fingerprint !== fingerprint)
                throw new HttpError(422, { error: "idempotency_key_reused", error_description: "the key was used with a different request body" });
            if (existing.pending) throw new HttpError(409, { error: "request_in_progress" });
            return { status: existing.status, body: existing.body, replayed: true };
        }
        let done!: () => void;
        const entry: Entry = { fingerprint, status: 0, body: undefined, expiresAt: Date.now() + this.ttlMs, pending: new Promise((r) => (done = r)) };
        this.entries.set(id, entry);
        try {
            const result = await fn();
            // An incomplete outcome isn't kept, so a retry with the same key resumes the work.
            if (result.keep === false) this.entries.delete(id);
            else Object.assign(entry, { status: result.status, body: result.body, pending: undefined });
            return { status: result.status, body: result.body, replayed: false };
        } catch (e) {
            this.entries.delete(id); // failures can be retried with the same key
            throw e;
        } finally {
            done();
        }
    }

    clear(): void {
        this.entries.clear();
    }
}
