// Types for theater-core.js (plain browser JavaScript, also used by the tests).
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
    ref: { kind: "call" | "audit" | "chat"; data: unknown };
};
export type Theater = {
    characterFor(label: string | undefined): string | undefined;
    beatsForCall(call: unknown): Beat[];
    beatsForAudit(event: unknown): Beat[];
    beatsForChat(item: unknown): Beat[];
    actor(id: string): { id: string; name: string; kind: string; kindLabel: string; tag: string; icon: string; zone: string } | undefined;
    channelOf(beat: Beat): "poppy" | "service" | "chat" | "none";
    cast: { id: string; name: string; x: number; y: number; kind: string; zone: string; icon: string; owner?: string }[];
};
export type Timeline = {
    queue: Beat[];
    setPlayed(i: number): void;
    addCall(call: unknown): Beat[];
    addAudit(event: unknown): Beat[];
    addChat(item: unknown): Beat[];
};
export function clip(text: unknown, max?: number): string;
export function interpolate(template: string, vars: Record<string, unknown>): string;
export function wrapText(text: string, max: number): string[];
export function insertBeat(queue: Beat[], beat: Beat, fromIndex?: number): number;
export function createTheater(script: unknown): Theater;
export function createTimeline(theater: Theater): Timeline;
export function beatLabel(beat: Beat, nameOf: (id: string) => string | undefined, kindOf?: (id: string) => string | undefined): string;
export function turnSteps(queue: Beat[], turnId: string): Beat[];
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
