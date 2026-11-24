// What the Personal Agent did, call by call, for the control panel and the tests. Every value
// that could be replayed is left out: a JWT appears decoded with its signature hidden, any other
// secret (access and refresh tokens, codes, PKCE verifier, password, cookies) only as its kind and
// length. The panel receives nothing else.
import { decodeJwt, decodeProtectedHeader } from "jose";

export type JwtView = { compact: string; header: Record<string, unknown>; claims: Record<string, unknown> };
export type SecretView = { secret: string; length: number };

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
        sessionJwt?: JwtView;
        delegation?: JwtView;
        clientAssertion?: JwtView;
        accessToken?: SecretView;
        cookie?: SecretView;
    };
    requestHeaders?: Record<string, string>;
    requestBody?: unknown;
    responseHeaders?: Record<string, string>;
    responseBody?: unknown;
    error?: string;
};

export type StepRecord = { title: string; ok: boolean; detail: string; calls: number[] };

// Fields whose value is a secret, and how the panel names them.
const SECRETS: Record<string, string> = {
    access_token: "access token",
    refresh_token: "refresh token",
    id_token: "ID token",
    token: "token",
    code: "codice di autorizzazione",
    device_code: "device code",
    code_verifier: "verifier PKCE",
    client_assertion: "JWT firmato dal PA",
    password: "password",
};

// The one form a hidden value takes everywhere: "[oscurato · access token · 43 caratteri]".
export const hidden = (kind: string, value: string) => `[oscurato · ${kind} · ${value.length} caratteri]`;
const jwtCompact = (jwt: string) => `${jwt.slice(0, 12)}…[firma oscurata]`;

export function redactBody(value: unknown, depth = 0): unknown {
    if (depth > 6) return "…";
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactBody(v, depth + 1));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = SECRETS[k] && typeof v === "string" ? hidden(SECRETS[k], v) : redactBody(v, depth + 1);
        return out;
    }
    if (typeof value === "string" && value.length > 2000) return `${value.slice(0, 2000)}…`;
    return value;
}

// Secret query parameters (an authorization code in a redirect, for instance).
export function redactUrl(url: string): string {
    return url.replace(/([?&#])([a-z_]+)=([^&#]*)/gi, (m, sep: string, k: string, v: string) => (SECRETS[k] ? `${sep}${k}=${hidden(SECRETS[k], decodeURIComponent(v))}` : m));
}

export function describeJwt(jwt: string): JwtView {
    const header = decodeProtectedHeader(jwt) as Record<string, unknown>;
    return { compact: jwtCompact(jwt), header: typeof header.poppy_dlg === "string" ? { ...header, poppy_dlg: jwtCompact(header.poppy_dlg) } : header, claims: decodeJwt(jwt) as Record<string, unknown> };
}

// The request as sent, without secrets; the credentials it carried, decoded where that is safe.
export function describeRequest(headers: Record<string, string>, body: Record<string, unknown> | undefined): { requestHeaders: Record<string, string>; credentials: CallRecord["credentials"] } {
    const credentials: CallRecord["credentials"] = {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
        const name = k.toLowerCase();
        if (name === "poppy-session") {
            credentials.sessionJwt = describeJwt(v);
            const dlg = credentials.sessionJwt.header.poppy_dlg;
            const raw = (decodeProtectedHeader(v) as { poppy_dlg?: unknown }).poppy_dlg;
            if (typeof raw === "string" && dlg) credentials.delegation = describeJwt(raw);
            out[name] = credentials.sessionJwt.compact;
        } else if (name === "authorization") {
            const token = v.replace(/^Bearer\s+/i, "");
            credentials.accessToken = { secret: "access token", length: token.length };
            out[name] = `Bearer ${hidden("access token", token)}`;
        } else if (name === "cookie") {
            credentials.cookie = { secret: "cookie", length: v.length };
            out[name] = hidden("cookie", v);
        } else out[name] = v;
    }
    if (typeof body?.client_assertion === "string") credentials.clientAssertion = describeJwt(body.client_assertion);
    return { requestHeaders: out, credentials };
}

const KEEP_HEADERS = ["content-type", "www-authenticate", "retry-after", "cache-control", "location", "set-cookie", "idempotent-replayed", "allow"];

export function keepHeaders(h: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of KEEP_HEADERS) {
        if (h[k] === undefined) continue;
        out[k] = k === "set-cookie" ? h[k].replace(/=([^;]+)/g, (_m, v: string) => `=${hidden("cookie", v)}`) : k === "location" ? redactUrl(h[k]) : h[k];
    }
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
