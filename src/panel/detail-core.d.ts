// Types for detail-core.js (plain browser JavaScript, also used by the tests).
import type { Beat } from "./sequence-core.js";
export type Explanation = { title: string; what: string; why: string; enables: string; refs: { label: string; href: string }[] };
export function originOf(name: string): "poppy" | "std" | "company";
export function hiddenValue(v: unknown): { kind: string; length: number } | null;
export function explain(content: unknown, ref: { kind: string; data: unknown }): Explanation | undefined;
export function statusMeaning(content: unknown, call: unknown): string;
export function curlFor(call: unknown): string;
export function relatedIndexes(queue: Beat[], index: number): number[];
