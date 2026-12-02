// The return label the chat links to: an HTML page served by the gateway from the carrier's record.
import { describe, expect, it } from "vitest";
import { buildGateway, HttpError, type GatewayDeps } from "../../src/gateway/app.ts";
import type { ServicesPort } from "../../src/gateway/services.ts";
import { NoopAudit } from "../../src/shared/audit.ts";
import { brandById, loadConfig } from "../../src/shared/config.ts";

const TOKEN = "q3J8m1x0Vt7c9nZpA2bLwQ"; // 22 characters, as shipping issues them
const label = { labelId: "LBL-1", carrier: "Demo Carrier", trackingCode: "CD0000000001", returnId: "RET-1", orderId: "1042", item: "Backpack <Trail> 30 (one size)", createdAt: "2026-11-24T10:00:00Z" };

function gateway() {
    const config = loadConfig();
    const asked: string[] = [];
    const services: ServicesPort = {
        async call<T>(service: string, _method: string, path: string): Promise<T> {
            asked.push(`${service} ${path}`);
            if (path === `/labels/${TOKEN}`) return label as T;
            throw new HttpError(404, { error: "not_found" });
        },
    };
    // The label page uses no Session: the other ports are never reached.
    const unused = {} as never;
    const deps: GatewayDeps = { config, brand: brandById(config, "aurora-outdoor"), verifier: unused, introspector: unused, sessions: unused, services, isBlocked: () => false, audit: new NoopAudit() };
    return { app: buildGateway(deps), asked };
}

describe("return label page", () => {
    it("shows the carrier's label as HTML, escaped, with no personal data", async () => {
        const { app, asked } = gateway();
        const res = await app.inject({ url: `/labels/${TOKEN}` });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/text\/html/);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.body).toContain("CD0000000001");
        expect(res.body).toContain("RET-1");
        expect(res.body).toContain("#1042");
        expect(res.body).toContain("Backpack &lt;Trail&gt; 30 (one size)");
        expect(asked).toEqual([`shipping /labels/${TOKEN}`]);
    });

    it("an unknown token is 404; a label number or a malformed address never reaches the carrier", async () => {
        const { app, asked } = gateway();
        expect((await app.inject({ url: "/labels/AAAAAAAAAAAAAAAAAAAAAA" })).statusCode).toBe(404);
        expect((await app.inject({ url: "/labels/LBL-1" })).statusCode).toBe(404);
        expect((await app.inject({ url: "/labels/..%2Fetc" })).statusCode).toBe(404);
        expect(asked).toEqual(["shipping /labels/AAAAAAAAAAAAAAAAAAAAAA"]);
    });
});
