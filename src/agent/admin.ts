// Reset of every service, gateway and the login server back to the seeded state, over the
// internal network with the demo's admin token.
import type { AppConfig } from "../shared/config.ts";

export interface AdminPort {
    reset(): Promise<void>;
}

export class HttpAdmin implements AdminPort {
    private config: AppConfig;
    private token: string;

    constructor(config: AppConfig, token: string) {
        this.config = config;
        this.token = token;
    }

    async reset(): Promise<void> {
        const s = this.config.internal.services;
        const urls = [
            ...Object.values(s).map((u) => `${u}/__reset`),
            ...Object.values(this.config.internal.gatewayJwks).map((u) => `${u.replace(/\/internal\/jwks$/, "")}/__reset`),
        ];
        await Promise.all(
            urls.map((u) =>
                fetch(u, { method: "POST", headers: { "x-admin-token": this.token }, signal: AbortSignal.timeout(5000) }).catch(() => undefined),
            ),
        );
    }
}
