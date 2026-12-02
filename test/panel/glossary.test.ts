// Everything the panel can show explains itself: every protocol field (Poppy, standards, MCP) in the
// origin map and every field a recorded demo run rendered has a glossary entry; every credential
// badge, phase and participant has one too. A field added without an entry fails here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ORIGIN_FIELDS, glossaryEntry, originOf } from "../../src/panel/detail-core.js";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const glossary = read("../../src/panel/glossary.json");
const script = read("../../src/panel/sequence-script.json");
const rendered = read("./fixtures/rendered-fields.json") as Record<string, string[] | string>;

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
