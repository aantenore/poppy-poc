// Session records (spec 5.3 step 4, 5.5).
import { describe, expect, it } from "vitest";
import { SessionStore } from "../src/gateway/session-store.ts";

describe("SessionStore", () => {
    it("starts, continues, rejects another User ID on the same sid, and remembers ended Sessions", () => {
        let t = 0;
        const s = new SessionStore({ idleSeconds: 10, endedMemorySeconds: 100 }, () => t);
        expect(s.lookupOrStart("c", "sid", "u1", undefined)).toMatchObject({ kind: "ok", created: true });
        expect(s.lookupOrStart("c", "sid", "u1", undefined)).toMatchObject({ kind: "ok", created: false });
        expect(s.lookupOrStart("c", "sid", "u2", undefined)).toEqual({ kind: "mismatch" });
        expect(s.lookupOrStart("c", "sid", "u1", "agent")).toEqual({ kind: "mismatch" });
        expect(s.lookupOrStart("other", "sid", "u2", undefined)).toMatchObject({ kind: "ok", created: true });
        t = 11_000;
        expect(s.lookupOrStart("c", "sid", "u1", undefined)).toEqual({ kind: "ended" });
        t = 200_000;
        expect(s.lookupOrStart("c", "sid", "u1", undefined)).toMatchObject({ kind: "ok", created: true });
    });
});
