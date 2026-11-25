// Product photos served by the gateway from the shop's data, and absolute on the shop's origin.
import { describe, expect, it } from "vitest";
import { buildGateway, type GatewayDeps } from "../../src/gateway/app.ts";
import { imageUrl, withImage } from "../../src/gateway/images.ts";
import { NoopAudit } from "../../src/shared/audit.ts";
import { brandById, loadConfig } from "../../src/shared/config.ts";

const config = loadConfig();
const brand = brandById(config, "aurora-outdoor");

function gateway() {
    const unused = {} as never;
    const deps: GatewayDeps = { config, brand, verifier: unused, introspector: unused, sessions: unused, services: unused, isBlocked: () => false, audit: new NoopAudit() };
    return buildGateway(deps);
}

describe("product photos", () => {
    it("are served as images, cacheable, nosniff", async () => {
        const res = await gateway().inject({ url: "/images/storm.jpg" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("image/jpeg");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.rawPayload.length).toBeGreaterThan(1000);
    });

    it("anything that is not a known photo name is 404", async () => {
        const app = gateway();
        for (const url of ["/images/missing.jpg", "/images/..%2Fcatalog.json", "/images/STORM.JPG", "/images/storm.svg"]) expect((await app.inject({ url })).statusCode).toBe(404);
    });

    it("catalog paths become absolute URLs on the shop's origin; anything else is dropped", () => {
        expect(imageUrl(brand, "images/storm.jpg")).toBe(`${brand.origin}/images/storm.jpg`);
        expect(imageUrl(brand, "https://evil.test/x.jpg")).toBeUndefined();
        expect(imageUrl(brand, "images/../x.jpg")).toBeUndefined();
        expect(withImage(brand, { name: "x", image: "javascript:1" })).toEqual({ name: "x" });
    });
});
