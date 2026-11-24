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
        opts: { json?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {},
    ): Promise<AgentResponse> {
        const token = this.accessToken;
        const headers: Record<string, string> = { ...(opts.headers ?? {}), "poppy-session": await this.sessionHeader(method, url, token), "poppy-version": PROTOCOL_VERSION };
        if (token) headers.authorization = `Bearer ${token}`;
        return this.http.send(method, url, { headers, json: opts.json, timeoutMs: opts.timeoutMs });
    }
}
