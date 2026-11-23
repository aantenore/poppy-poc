// The Personal Agent's HTTP client: every call goes through the address policy and is recorded.
import { httpRequest, type FetchPolicy, type RawResponse } from "../shared/safe-fetch.ts";
import { describeSessionJwt, keepHeaders, redactBody, type CallRecord, type Trace } from "./trace.ts";

export type AgentResponse = RawResponse & { json: unknown; call: CallRecord };

export class AgentHttp {
    private policy: FetchPolicy;
    private trace: Trace;
    private actor: string;
    private labelFor: (host: string) => string;

    constructor(opts: { policy: FetchPolicy; trace: Trace; actor: string; labelFor: (host: string) => string }) {
        this.policy = opts.policy;
        this.trace = opts.trace;
        this.actor = opts.actor;
        this.labelFor = opts.labelFor;
    }

    // Same client and trace, recorded under another actor (e.g. the agent's own browser).
    withActor(actor: string): AgentHttp {
        return new AgentHttp({ policy: this.policy, trace: this.trace, actor, labelFor: this.labelFor });
    }

    async send(
        method: string,
        url: string,
        opts: { headers?: Record<string, string>; json?: unknown; form?: Record<string, string> | URLSearchParams; credentials?: CallRecord["credentials"]; timeoutMs?: number } = {},
    ): Promise<AgentResponse> {
        const headers: Record<string, string> = { accept: "application/json", ...(opts.headers ?? {}) };
        let body: string | undefined;
        if (opts.json !== undefined) {
            body = JSON.stringify(opts.json);
            headers["content-type"] = "application/json";
        } else if (opts.form) {
            body = new URLSearchParams(opts.form).toString();
            headers["content-type"] = "application/x-www-form-urlencoded";
        }
        const credentials = { ...(opts.credentials ?? {}) };
        if (headers["poppy-session"]) credentials.sessionJwt = describeSessionJwt(headers["poppy-session"]);
        if (headers.authorization) credentials.accessToken = "presente";
        const started = Date.now();
        const base = {
            at: new Date(started).toISOString(),
            actor: this.actor,
            target: this.labelFor(new URL(url).host),
            method,
            url,
            credentials,
            requestBody: opts.json !== undefined ? redactBody(opts.json) : opts.form ? redactBody(opts.form instanceof URLSearchParams ? formObject(opts.form) : opts.form) : undefined,
        };
        try {
            const res = await httpRequest(url, { method, headers, body }, opts.timeoutMs ? { ...this.policy, timeoutMs: opts.timeoutMs } : this.policy);
            let json: unknown;
            try {
                json = res.text ? JSON.parse(res.text) : undefined;
            } catch {
                json = undefined;
            }
            const call = this.trace.addCall({
                ...base,
                status: res.status,
                durationMs: Date.now() - started,
                responseHeaders: keepHeaders(res.headers),
                responseBody: json !== undefined ? redactBody(json) : res.text ? res.text.slice(0, 500) : undefined,
            });
            return { ...res, json, call };
        } catch (e) {
            this.trace.addCall({ ...base, status: "error", durationMs: Date.now() - started, error: (e as Error).message });
            throw e;
        }
    }
}

// Repeated fields (such as several "scope" checkboxes) become lists.
function formObject(form: URLSearchParams): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    for (const k of new Set(form.keys())) {
        const all = form.getAll(k);
        out[k] = all.length > 1 ? all : all[0];
    }
    return out;
}
