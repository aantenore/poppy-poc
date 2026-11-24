// What the Personal Agent did, step by step, for the control panel and the tests.
// Credentials are never recorded: a Session JWT appears only as its decoded claims (it can't be
// replayed without the signature), an access token only as "present".
import { decodeJwt, decodeProtectedHeader } from "jose";

export type CallRecord = {
    seq: number;
    at: string;
    actor: string;
    target: string;
    method: string;
    url: string;
    status: number | "error";
    durationMs: number;
    credentials: {
        sessionJwt?: { header: Record<string, unknown>; claims: Record<string, unknown> };
        accessToken?: "presente";
        clientAssertion?: "presente";
    };
    requestBody?: unknown;
    responseHeaders?: Record<string, string>;
    responseBody?: unknown;
    error?: string;
};

export type StepRecord = { title: string; ok: boolean; detail: string; calls: number[] };

const SECRET_KEYS = /^(access_token|refresh_token|token|code|code_verifier|client_assertion|password|device_code|id_token)$/i;

export function redactBody(value: unknown, depth = 0): unknown {
    if (depth > 6) return "…";
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactBody(v, depth + 1));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) ? "[redatto]" : redactBody(v, depth + 1);
        return out;
    }
    if (typeof value === "string" && value.length > 2000) return `${value.slice(0, 2000)}…`;
    return value;
}

export function describeSessionJwt(jwt: string): CallRecord["credentials"]["sessionJwt"] {
    const h = decodeProtectedHeader(jwt) as Record<string, unknown>;
    return {
        header: { typ: h.typ, alg: h.alg, kid: h.kid, poppy_dlg: "[delega: JWT firmato con la chiave in jwks_uri]" },
        claims: decodeJwt(jwt) as Record<string, unknown>,
    };
}

const KEEP_HEADERS = ["content-type", "www-authenticate", "retry-after", "cache-control", "location", "set-cookie"];

export function keepHeaders(h: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of KEEP_HEADERS) if (h[k] !== undefined) out[k] = k === "set-cookie" ? h[k].replace(/=([^;]+)/, "=[redatto]") : h[k];
    return out;
}

export class Trace {
    readonly calls: CallRecord[] = [];
    readonly steps: StepRecord[] = [];
    private seq = 0;
    private stepStart = 0;
    private listener?: (c: CallRecord) => void;

    constructor(listener?: (c: CallRecord) => void) {
        this.listener = listener;
    }

    addCall(c: Omit<CallRecord, "seq">): CallRecord {
        const rec = { ...c, seq: ++this.seq };
        this.calls.push(rec);
        this.listener?.(rec);
        return rec;
    }

    // Closes a step with the calls made since the previous one.
    step(title: string, ok: boolean, detail: string): StepRecord {
        const calls = this.calls.slice(this.stepStart).map((c) => c.seq);
        this.stepStart = this.calls.length;
        const s = { title, ok, detail, calls };
        this.steps.push(s);
        return s;
    }
}
