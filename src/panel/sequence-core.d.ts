// Types for sequence-core.js (plain browser JavaScript, also used by the tests).
export type Outcome = { ok: boolean; reason: string };
export type Beat = {
    t: number;
    kind: "request" | "reply" | "thought";
    from: string;
    to: string;
    text: string;
    badge?: string;
    outcome?: Outcome;
    outcomeOn?: string;
    standalone?: boolean;
    turnId?: string;
    final?: boolean;
    chatType?: string;
    channel?: "poppy" | "service" | "chat" | "none";
    group?: string;
    phase?: string;
    flag?: string;
    chat?: boolean;
    ref: { kind: "call" | "audit" | "chat"; data: unknown };
};
export type Sequence = {
    characterFor(label: string | undefined): string | undefined;
    beatsForCall(call: unknown): Beat[];
    beatsForAudit(event: unknown): Beat[];
    beatsForChat(item: unknown): Beat[];
    actor(id: string): { id: string; name: string; title: string; sub: string; kind: string; kindLabel: string; tag: string; icon: string; zone: string } | undefined;
    channelOf(beat: Beat): "poppy" | "service" | "chat" | "none";
    cast: { id: string; name: string; title?: string; sub?: string; kind: string; zone: string; icon: string; owner?: string }[];
};
export type VisibleColumn = { id: string; group?: string; collapsed?: boolean; name?: string; sub?: string; icon?: string; members?: string[] };
export function visibleColumns(script: unknown, opts?: { seen?: Set<string>; expanded?: Set<string>; hidden?: Set<string> }): VisibleColumn[];
export function displayColumn(script: unknown, columns: VisibleColumn[], id: string): string;
export type Timeline = {
    queue: Beat[];
    setPlayed(i: number): void;
    addCall(call: unknown): Beat[];
    addAudit(event: unknown): Beat[];
    addChat(item: unknown): Beat[];
};
export function clip(text: unknown, max?: number): string;
export function interpolate(template: string, vars: Record<string, unknown>): string;
export function insertBeat(queue: Beat[], beat: Beat, fromIndex?: number): number;
export function createSequence(script: unknown): Sequence;
export function createTimeline(seq: Sequence): Timeline;
export function beatLabel(beat: Beat, nameOf: (id: string) => string | undefined, kindOf?: (id: string) => string | undefined): string;
export type Player = { i: number; current: Beat | null; elapsed: number; arrived: boolean; playing: boolean; step: boolean; speed: number };
export type PlayerEvent = { type: "start" | "arrive" | "end"; index: number; beat: Beat } | { type: "paused" };
export function createPlayer(): Player;
export function advancePlayer(p: Player, queue: Beat[], dt: number, timing: { travel(b: Beat): number; hold(b: Beat): number }): PlayerEvent[];
export type PacerAction = { type: "final"; turnId: string; reply: unknown } | { type: "step"; beat: Beat; index: number };
export type ChatPacer = {
    readonly instant: boolean;
    setInstant(v: boolean): PacerAction[];
    onReply(turnId: string, reply: unknown): PacerAction[];
    onBeatStart(beat: Beat, index: number): PacerAction[];
    flush(turnId: string): PacerAction[];
    waiting(turnId: string): boolean;
};
export function createChatPacer(): ChatPacer;
export type Pace = { travelMs: number; holdMs: number; replyHoldMs: number; thoughtMs: number; separatorMs: number; minHoldMs: number; turnBudgetMs: number; hurryBudgetMs: number; hurry?: boolean };
export function paceFor(beat: Beat, beats: number, pace: Pace, folded?: boolean): { travel: number; hold: number };
export function turnLength(p: Player, queue: Beat[]): number;
export function progress(p: Player, queue: Beat[]): { drawn: number; total: number; behind: number; playing: boolean };
export function skipPlayer(p: Player, queue: Beat[], until?: number): PlayerEvent[];
export function catchUpTarget(p: Player, queue: Beat[]): number | null;
export type Row =
    | { type: "beat"; index: number; key: string; parent?: string }
    | { type: "group"; group: string; key: string; indexes: number[]; parent?: undefined }
    | { type: "call"; index: number; key: string; reply?: number; inner: number[]; parent?: undefined }
    | { type: "phase"; phase: string; key: string; parent?: undefined };
export function layoutRows(queue: Beat[], shown: number[], open?: Set<string>, opts?: { grouped?: boolean; merge?: boolean; phases?: boolean }): Row[];
export function isStepRow(row: Row): boolean;
export function numberRows(rows: Row[], queue: Beat[]): Map<number, number>;
export function currentPhase(rows: Row[]): string | undefined;
export function markFlagged(queue: Beat[], item: unknown): number[];
