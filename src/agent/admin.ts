// Admin calls over the internal network, authenticated with the demo's admin token.
import type { AppConfig } from "../shared/config.ts";
import type { AdminPort } from "./scenarios/types.ts";

export class HttpAdmin implements AdminPort {
    private config: AppConfig;
    private token: string;

    constructor(config: AppConfig, token: string) {
        this.config = config;
        this.token = token;
    }

    private async call<T>(url: string, method = "GET", body?: unknown): Promise<T> {
        const res = await fetch(url, {
            method,
            headers: { "x-admin-token": this.token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`${method} ${url}: HTTP ${res.status}`);
        return (await res.json()) as T;
    }

    private gatewayAdmin(brandId: string): string {
        return this.config.internal.gatewayJwks[`gateway-${brandId}`].replace(/\/internal\/jwks$/, "");
    }

    async reset(): Promise<void> {
        const s = this.config.internal.services;
        const urls = [
            ...Object.entries(s).filter(([k]) => k !== "login-admin").map(([, u]) => `${u}/__reset`),
            `${s["login-admin"]}/__reset`,
            ...Object.keys(this.config.internal.gatewayJwks).map((g) => `${this.config.internal.gatewayJwks[g].replace(/\/internal\/jwks$/, "")}/__reset`),
        ];
        await Promise.all(urls.map((u) => this.call(u, "POST").catch(() => undefined)));
    }

    async block(clientId: string, blocked: boolean): Promise<void> {
        await this.call(`${this.config.internal.services["login-admin"]}/internal/admin/block`, "POST", { clientId, blocked });
    }

    async paymentsTimeoutNext(n: number): Promise<void> {
        await this.call(`${this.config.internal.services.payments}/__faults`, "POST", { timeoutNext: n });
    }

    async refunds() {
        return (await this.call<{ refunds: { refundId: string; idempotencyKey: string }[] }>(`${this.config.internal.services.payments}/__refunds`)).refunds;
    }

    async sessions(brandId: string) {
        return (await this.call<{ sessions: unknown[] }>(`${this.gatewayAdmin(brandId)}/internal/admin/sessions`)).sessions;
    }

    async grants() {
        return (await this.call<{ grants: { clientId: string; accountId: string; scopes: string[]; revokedAt?: string }[] }>(`${this.config.internal.services["login-admin"]}/internal/admin/grants`)).grants;
    }

    async auditEvents(filter: { sid?: string; component?: string }) {
        const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
        return (await this.call<{ events: { component: string; action: string; outcome: string; sid?: string; target?: string; detail?: string }[] }>(`${this.config.internal.services.audit}/events?${q}`)).events;
    }

    async contactCenter(available: boolean): Promise<void> {
        await this.call(`${this.config.internal.services["contact-center"]}/__availability`, "POST", { available });
    }
}
