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
        opts: { json?: unknown; headers?: Record<string, string>; signedIn?: boolean; withoutSession?: boolean; timeoutMs?: number } = {},
    ): Promise<AgentResponse> {
        const token = opts.signedIn === false ? undefined : this.accessToken;
        const headers: Record<string, string> = { ...(opts.headers ?? {}) };
        if (!opts.withoutSession) {
            headers["poppy-session"] = await this.sessionHeader(method, url, token);
            headers["poppy-version"] = PROTOCOL_VERSION;
        }
        if (token) headers.authorization = `Bearer ${token}`;
        return this.http.send(method, url, { headers, json: opts.json, timeoutMs: opts.timeoutMs });
    }
}

// Minimal MCP client over Streamable HTTP (MCP 2025-06-18): each JSON-RPC message is one POST
// carrying the Session header.
export class McpClient {
    private session: CompanySession;
    private url: string;
    private nextId = 1;
    private protocolVersion: string | undefined;

    constructor(session: CompanySession, url: string) {
        this.session = session;
        this.url = url;
    }

    private async rpc(method: string, params: unknown, notification = false): Promise<AgentResponse> {
        const msg: Record<string, unknown> = { jsonrpc: "2.0", method, params };
        if (!notification) msg.id = this.nextId++;
        const headers: Record<string, string> = { accept: "application/json, text/event-stream" };
        if (this.protocolVersion) headers["mcp-protocol-version"] = this.protocolVersion;
        return this.session.send("POST", this.url, { json: msg, headers });
    }

    async initialize(): Promise<AgentResponse> {
        const res = await this.rpc("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "poppy-personal-agent", version: "1.0.0" },
        });
        const v = (res.json as { result?: { protocolVersion?: string } })?.result?.protocolVersion;
        this.protocolVersion = v ?? "2025-06-18";
        if (res.status === 200) await this.rpc("notifications/initialized", {}, true);
        return res;
    }

    async callTool(name: string, args: Record<string, unknown>): Promise<{ res: AgentResponse; result: unknown }> {
        const res = await this.rpc("tools/call", { name, arguments: args });
        const result = (res.json as { result?: { structuredContent?: unknown } })?.result?.structuredContent;
        return { res, result };
    }
}
