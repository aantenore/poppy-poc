// Types for detail-core.js (plain browser JavaScript, also used by the tests).
import type { Beat } from "./sequence-core.js";
export type Explanation = { title: string; what: string; why: string; enables: string; refs: { label: string; href: string }[] };
export type Origin = "poppy" | "std" | "mcp" | "company";
export const ORIGIN_FIELDS: Record<"poppy" | "std" | "mcp", string[]>;
export function originOf(name: string): Origin;
export type GlossaryEntry = { title: string; origin?: Origin; text: string; ref?: { label: string; href: string } };
export function glossaryEntry(glossary: unknown, tip: string | undefined, title?: string): GlossaryEntry | null;
export function hiddenValue(v: unknown): { kind: string; length: number } | null;
export function explain(content: unknown, ref: { kind: string; data: unknown }): Explanation | undefined;
export function statusMeaning(content: unknown, call: unknown): string;
export function curlFor(call: unknown): string;
export function relatedIndexes(queue: Beat[], index: number): number[];
export function valueParts(glossary: unknown, s: string, inText?: boolean): { text: string; tip?: string }[];
export function hostRoles(config: unknown): Record<string, string>;
export function endpointIndex(glossary: unknown, roles: Record<string, string>, url: string, base?: string, role?: string): number;
