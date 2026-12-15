// A Session at one Company: every request carries a fresh Session JWT (5.2) and Poppy-Version (3.4).
import type { AgentIdentity } from "./identity.ts";
import type { AgentHttp, AgentResponse } from "./http.ts";
import type { Company } from "./discovery.ts";
import { randomId, signSessionJwt } from "./signer.ts";

export const PROTOCOL_VERSION = "1.0";

export class CompanySession {
    readonly sid = randomId(16); // random and never reused (5.2)
    readonly userId: string;
    readonly company: Company;
    private identity: AgentIdentity;
    private http: AgentHttp;
    accessToken: string | undefined;

    constructor(identity: AgentIdentity, company: Company, http: AgentHttp) {
        this.identity = identity;
        this.company = company;
        this.http = http;
        this.userId = identity.userIdFor(company.identifier);
    }

    async sessionHeader(method: string, url: string, accessToken?: string): Promise<string> {
        const delegation = await this.identity.delegationFor(this.userId);
        return signSessionJwt(
            { clientId: this.identity.clientId, audience: this.company.identifier, sid: this.sid, userId: this.userId, method, url, accessToken },
            delegation,
        );
    }

    async send(
        method: string,
        url: string,
        opts: { json?: unknown; headers?: Record<string, string>; timeoutMs?: number; withoutToken?: boolean; token?: string } = {},
    ): Promise<AgentResponse> {
        // withoutToken: a signed-out call, e.g. at a service whose tokens are issued for it alone (4.5).
        // `token`: a token for another resource of the Company, such as its MCP server (4.5).
        const token = opts.withoutToken ? undefined : (opts.token ?? this.accessToken);
        const headers: Record<string, string> = { ...(opts.headers ?? {}), "poppy-session": await this.sessionHeader(method, url, token), "poppy-version": PROTOCOL_VERSION };
        if (token) headers.authorization = `Bearer ${token}`;
        return this.http.send(method, url, { headers, json: opts.json, timeoutMs: opts.timeoutMs });
    }
}

type Send = (method: string, url: string, opts: { json?: unknown; headers?: Record<string, string> }) => Promise<AgentResponse>;

// Minimal MCP client over Streamable HTTP (MCP 2025-06-18): each JSON-RPC message is one POST,
// sent by the caller with the Poppy Session header (section 7).
export class McpClient {
    private send: Send;
    private url: string;
    private nextId = 1;
    private protocolVersion: string | undefined;

    constructor(send: Send, url: string) {
        this.send = send;
        this.url = url;
    }

    get initialized(): boolean {
        return this.protocolVersion !== undefined;
    }

    private rpc(method: string, params: unknown, notification = false): Promise<AgentResponse> {
        const msg: Record<string, unknown> = { jsonrpc: "2.0", method, params };
        if (!notification) msg.id = this.nextId++;
        const headers: Record<string, string> = { accept: "application/json, text/event-stream" };
        if (this.protocolVersion) headers["mcp-protocol-version"] = this.protocolVersion;
        return this.send("POST", this.url, { json: msg, headers });
    }

    async initialize(): Promise<AgentResponse> {
        const res = await this.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "poppy-personal-agent", version: "1.0.0" } });
        if (res.status !== 200) return res;
        this.protocolVersion = (res.json as { result?: { protocolVersion?: string } })?.result?.protocolVersion ?? "2025-06-18";
        await this.rpc("notifications/initialized", {}, true);
        return res;
    }

    // `result`: the tool's structured content; `failed`: an HTTP error, a JSON-RPC error or a tool error.
    async callTool(name: string, args: Record<string, unknown>): Promise<{ res: AgentResponse; result: unknown; failed: boolean }> {
        const res = await this.rpc("tools/call", { name, arguments: args });
        const body = res.json as { result?: { structuredContent?: unknown; isError?: boolean }; error?: unknown } | undefined;
        return { res, result: body?.result?.structuredContent, failed: res.status !== 200 || !body?.result || body.result.isError === true };
    }
}
