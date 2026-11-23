// Session records (spec 5.3 step 4, 5.5), keyed by client_id, sid and User ID.
export type SessionRecord = {
    clientId: string;
    sid: string;
    userId: string;
    agentId: string | undefined;
    createdAt: number;
    lastSeenAt: number;
    endedAt: number | undefined;
    accountId: string | undefined; // the account the Session has used (5.4)
};

export type LookupResult =
    | { kind: "ok"; session: SessionRecord; created: boolean }
    | { kind: "ended" }
    | { kind: "mismatch" };

export class SessionStore {
    private byKey = new Map<string, SessionRecord>();
    private bySid = new Map<string, string>(); // client_id + sid -> key
    private idleMs: number;
    private endedMemoryMs: number;
    private now: () => number;

    constructor(opts: { idleSeconds: number; endedMemorySeconds: number }, now: () => number = () => Date.now()) {
        this.idleMs = opts.idleSeconds * 1000;
        this.endedMemoryMs = opts.endedMemorySeconds * 1000;
        this.now = now;
    }

    private static key(clientId: string, sid: string, userId: string): string {
        return `${clientId}\n${sid}\n${userId}`;
    }

    lookupOrStart(clientId: string, sid: string, userId: string, agentId: string | undefined): LookupResult {
        const t = this.now();
        const sidKey = `${clientId}\n${sid}`;
        const key = SessionStore.key(clientId, sid, userId);
        const existingKey = this.bySid.get(sidKey);
        if (existingKey && existingKey !== key) return { kind: "mismatch" }; // known sid, other User ID
        const found = this.byKey.get(key);
        if (found) {
            if (found.endedAt === undefined && t - found.lastSeenAt > this.idleMs) found.endedAt = t;
            if (found.endedAt !== undefined) {
                if (t - found.endedAt > this.endedMemoryMs) {
                    this.byKey.delete(key);
                    this.bySid.delete(sidKey);
                } else return { kind: "ended" };
            } else {
                if (found.agentId !== agentId) return { kind: "mismatch" }; // 5.2: same agent_id in a Session
                found.lastSeenAt = t;
                return { kind: "ok", session: found, created: false };
            }
        }
        const session: SessionRecord = {
            clientId, sid, userId, agentId, createdAt: t, lastSeenAt: t, endedAt: undefined, accountId: undefined,
        };
        this.byKey.set(key, session);
        this.bySid.set(sidKey, key);
        return { kind: "ok", session, created: true };
    }

    // Whether the Session is still live, without starting or touching it (for the website cookie, 6).
    isActive(clientId: string, sid: string, userId: string): boolean {
        const s = this.byKey.get(SessionStore.key(clientId, sid, userId));
        return !!s && s.endedAt === undefined && this.now() - s.lastSeenAt <= this.idleMs;
    }

    end(clientId: string, sid: string, userId: string): void {
        const s = this.byKey.get(SessionStore.key(clientId, sid, userId));
        if (s && s.endedAt === undefined) s.endedAt = this.now();
    }

    list(): SessionRecord[] {
        return [...this.byKey.values()];
    }

    clear(): void {
        this.byKey.clear();
        this.bySid.clear();
    }
}
