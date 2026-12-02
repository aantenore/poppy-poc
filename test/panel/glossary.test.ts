// Everything the panel can show explains itself: every protocol field (Poppy, standards, MCP) in the
// origin map and every field a recorded demo run rendered has a glossary entry; every credential
// badge, phase and participant has one too. A field added without an entry fails here.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ORIGIN_FIELDS, endpointIndex, glossaryEntry, hostRoles, originOf, valueParts } from "../../src/panel/detail-core.js";
import { hostWithPort, loadConfig } from "../../src/shared/config.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const glossary = read("../../src/panel/glossary.json");
const script = read("../../src/panel/sequence-script.json");
const rendered = read("./fixtures/rendered-fields.json") as Record<string, string[] | string>;
// A recorded run's calls as the trace keeps them (secrets redacted): discovery documents, API and
// MCP calls, sign-in and token exchange.
const recorded = read("./fixtures/recorded-calls.json").calls as Record<string, unknown>[];

// Every key, at any depth, and every string value under a key whose values are protocol vocabulary
// (glossary.valueKeys; a scope list is split into its scopes).
function walk(v: unknown, keys: Set<string>, values: Set<string>, key?: string): void {
    if (Array.isArray(v)) for (const x of v) walk(x, keys, values, key);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (keys.add(k), walk(x, keys, values, k));
    else if (typeof v === "string" && key && glossary.valueKeys.includes(key)) for (const t of key.startsWith("scope") ? v.split(/\s+/) : [v]) values.add(t);
}

// Keys that are data, not vocabulary: OpenAPI paths, status codes, media types.
const vocabulary = (k: string) => !k.startsWith("/") && !/^\d{3}$/.test(k) && !/^[a-z]+\/[a-z0-9.+-]+$/i.test(k);
const missing = (names: string[]) => names.filter(vocabulary).filter((k) => !glossary.terms[k.toLowerCase()]);

describe("glossary coverage", () => {
    it("explains every Poppy, standard and MCP field of the origin map", () => {
        for (const origin of ["poppy", "std", "mcp"] as const) expect(missing(ORIGIN_FIELDS[origin]), origin).toEqual([]);
    });

    it("explains every field a recorded demo run rendered", () => {
        const names = Object.entries(rendered).flatMap(([k, v]) => (k === "about" ? [] : (v as string[])));
        expect(names.length).toBeGreaterThan(100);
        expect(missing(names)).toEqual([]);
    });

    it("explains every key and protocol value of a recorded run, response bodies included, at any depth", () => {
        const keys = new Set<string>();
        const values = new Set<string>();
        for (const c of recorded) {
            for (const part of ["requestBody", "responseBody", "query", "requestHeaders", "responseHeaders"]) walk(c[part], keys, values);
            for (const jwt of ["sessionJwt", "delegation", "clientAssertion"]) walk(c[jwt], keys, values);
        }
        expect(keys.size).toBeGreaterThan(150);
        expect([...keys].filter(vocabulary).filter((k) => !["header", "claims"].includes(k)).filter((k) => !glossary.terms[k.toLowerCase()])).toEqual([]);
        expect(values.size).toBeGreaterThan(20);
        expect([...values].filter((v) => !glossary.values[v])).toEqual([]);
        // Values inside a challenge header, such as the scopes a 401 asks for.
        const challenges = recorded.map((c) => (c.responseHeaders as Record<string, string> | undefined)?.["www-authenticate"]).filter(Boolean) as string[];
        expect(challenges.length).toBeGreaterThan(0);
        for (const h of challenges) for (const scope of h.match(/scope="([^"]*)"/)?.[1].split(" ") ?? []) expect(glossary.values[scope], scope).toBeDefined();
    });

    it("gives Poppy and standard values a reference, and Aurora's values their origin", () => {
        for (const [v, e] of Object.entries(glossary.values) as [string, { text: string; ref?: { label: string } }][]) {
            if (!/^Chosen by Aurora/.test(e.text)) expect(e.ref?.label, v).toBeTruthy();
            expect(glossaryEntry(glossary, `value:${v}`), v).not.toBeNull();
        }
        expect(glossaryEntry(glossary, "value:poppy-session+jwt")).toMatchObject({ origin: "poppy", ref: { href: `${glossary.spec}#session-header` } });
        expect(glossaryEntry(glossary, "value:insufficient_scope")?.origin).toBe("std");
        expect(glossaryEntry(glossary, "value:orders:read")?.origin).toBe("company");
    });

    it("marks protocol values inside strings: whole values, scope lists, challenge headers", () => {
        expect(valueParts(glossary, "poppy-delegation+jwt")).toEqual([{ text: "poppy-delegation+jwt", tip: "value:poppy-delegation+jwt" }]);
        expect(valueParts(glossary, "orders:read returns:create").filter((p) => p.tip).map((p) => p.text)).toEqual(["orders:read", "returns:create"]);
        expect(valueParts(glossary, 'Bearer error="insufficient_scope", scope="orders:read"', true).filter((p) => p.tip).map((p) => p.text)).toEqual(["Bearer", "insufficient_scope", "orders:read"]);
        // Prose is left alone, even when a word happens to be a value elsewhere.
        expect(valueParts(glossary, "Three-layer waterproof jacket with a code")).toEqual([{ text: "Three-layer waterproof jacket with a code" }]);
    });

    it("explains every URL of a recorded run: the calls, URLs in bodies, redirects", () => {
        const config = loadConfig();
        const roles = hostRoles({ brands: config.brandsResolved, issuer: config.issuer, agents: config.agents.map((a) => hostWithPort(a.host, config.edgePort)) });
        const urls: [string, string | undefined][] = [];
        const collect = (v: unknown): void => {
            if (Array.isArray(v)) v.forEach(collect);
            else if (v && typeof v === "object") Object.values(v).forEach(collect);
            else if (typeof v === "string" && /^https:\/\//.test(v)) urls.push([v, undefined]);
        };
        for (const c of recorded) {
            urls.push([c.url as string, undefined]);
            collect(c.responseBody);
            collect(c.requestBody);
            const location = (c.responseHeaders as Record<string, string> | undefined)?.location;
            if (location) urls.push([location, c.url as string]);
        }
        expect(urls.length).toBeGreaterThan(40);
        // Product photos are Aurora's data, not an endpoint to explain one by one: they match /images/{file}.
        expect(urls.filter(([u, base]) => endpointIndex(glossary, roles, u, base) < 0).map(([u]) => u)).toEqual([]);
    });

    it("explains every route the gateway, the API description and the internal services offer", () => {
        const at = (role: string, path: string) => endpointIndex(glossary, {}, path.replace(/:(\w+)/g, "{$1}"), undefined, role);
        const routes = (dir: string, role: (file: string) => string) =>
            readdirSync(new URL(dir, import.meta.url))
                .filter((f) => f.endsWith(".ts"))
                .flatMap((f) => [...readFileSync(new URL(`${dir}/${f}`, import.meta.url), "utf8").matchAll(/app\.(?:get|post|put|patch|delete)\("([^"]+)"/g)].map((m) => [role(f), m[1]] as const))
                .filter(([, p]) => p !== "/healthz");
        const services = routes("../../src/services", (f) => f.replace(/\.ts$/, "")).filter(([r]) => !["kit", "main", "util", "audit"].includes(r));
        const gateway = [...routes("../../src/gateway/routes", () => "gateway"), ...routes("../../src/gateway", () => "gateway")];
        const openapi = recorded.find((c) => /openapi\.json$/.test(c.url as string))?.responseBody as { paths: Record<string, unknown> };
        const api = Object.keys(openapi.paths).map((p) => ["gateway", `/api/v1${p}`] as const);
        const all = [...services, ...gateway, ...api];
        expect(all.length).toBeGreaterThan(30);
        expect(all.filter(([r, p]) => at(r, p) < 0)).toEqual([]);
    });

    it("gives every endpoint an origin, and Poppy and standard ones a reference", () => {
        for (const e of glossary.endpoints as { host: string; path: string; origin: string; text: string; ref?: { label: string }; methods?: Record<string, string> }[]) {
            expect(["poppy", "std", "company"], e.path).toContain(e.origin);
            if (e.origin !== "company") expect(e.ref?.label, e.path).toBeTruthy();
            else expect(e.text, e.path).toMatch(/^Chosen by Aurora/);
        }
        const i = (glossary.endpoints as { path: string }[]).findIndex((e) => e.path === "/api/v1/checkout");
        expect(glossaryEntry(glossary, `method:${i}:POST`)).toMatchObject({ title: "POST /api/v1/checkout", text: expect.stringMatching(/cannot be undone/) });
        expect(glossaryEntry(glossary, `endpoint:${i}`, "/api/v1/checkout")?.origin).toBe("company");
    });

    it("gives protocol fields a reference and Aurora's fields their origin", () => {
        for (const [k, e] of Object.entries(glossary.terms) as [string, { text: string; ref?: { label: string; spec?: string; rfc?: string; url?: string } }][]) {
            expect(e.text.length, k).toBeGreaterThan(10);
            if (originOf(k) === "company") expect(e.text, k).toMatch(/^Chosen by Aurora/);
            else {
                expect(e.ref?.label, k).toBeTruthy();
                expect(e.ref?.spec !== undefined || e.ref?.rfc || e.ref?.url, k).toBeTruthy();
            }
            if (originOf(k) === "poppy") expect(e.ref?.label, k).toMatch(/^Poppy §/);
        }
    });

    it("explains every credential badge, phase and participant of the diagram", () => {
        expect(Object.keys(script.credentials).filter((k) => !glossary.badges[k])).toEqual([]);
        expect(script.phases.list.map((p: { id: string }) => p.id).filter((id: string) => !glossary.phases[id])).toEqual([]);
        expect(script.cast.map((c: { id: string }) => c.id).filter((id: string) => !glossary.actors[id])).toEqual([]);
        expect(glossary.actors.internal).toBeDefined(); // the collapsed services column
    });

    it("builds a tooltip with origin, text and a link to the reference", () => {
        const e = glossaryEntry(glossary, "term:Poppy-Session");
        expect(e).toMatchObject({ title: "Poppy-Session", origin: "poppy", ref: { href: `${glossary.spec}#session-header` } });
        expect(glossaryEntry(glossary, "term:iat")?.ref?.href).toMatch(/^https:\/\/www\.rfc-editor\.org\/rfc\/rfc7519/);
        expect(glossaryEntry(glossary, "badge:sessionJwt", "session pass")).toMatchObject({ title: "session pass", text: expect.any(String) });
        expect(glossaryEntry(glossary, "term:no-such-field")).toBeNull();
        expect(glossaryEntry(glossary, "nonsense")).toBeNull();
    });
});
