// Conversation records and events (spec 8.2-8.12). In memory; conversations outlive Sessions.
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";

export type Author = { type: "agent" | "human"; id?: string; name?: string; image?: string };
export type Message = {
    id?: string;
    role?: "user" | "company";
    author: Author;
    text?: string;
    data?: Record<string, unknown>;
    context?: Record<string, unknown>;
    extensions?: Record<string, unknown>;
    as_of_request?: string;
    as_of_cursor?: string;
};

export type ConvEvent =
    | { id: string; type: "message"; created_at: string; message: Message }
    | { id: string; type: "state"; created_at: string; handoff: "none" | "pending"; responder: "agent" | "human"; closed: boolean }
    | { id: string; type: "authorization"; created_at: string; error: "insufficient_scope"; scope: string }
    | { id: string; type: "user_requested"; created_at: string; reason: string }
    | { id: string; type: "direct_opened" | "direct_closed"; created_at: string; conversation_id: string };

export type Owner = { clientId: string; userId: string };

export type Conversation = {
    id: string;
    owner: Owner;
    accountId: string | undefined; // set once the conversation uses the User's account (8.2, 8.11)
    protocolVersion: string;
    parentId: string | undefined;
    directId: string | undefined; // open Direct Conversation of this parent
    userRequestedEventId: string | undefined;
    events: ConvEvent[];
    working: number; // requests accepted but not yet acted on, plus replies being written
    handoff: "none" | "pending";
    responder: "agent" | "human";
    closed: boolean;
    context: Record<string, unknown>;
    handoffId: string | undefined;
    operator: Author | undefined;
    queue: Promise<void>;
    emitter: EventEmitter;
    seq: number;
};

export const ID_RE = /^[A-Za-z0-9_-]{1,256}$/;

export class ConversationStore {
    readonly conversations = new Map<string, Conversation>();
    // Request IDs are unique per User across all requests (8.3): key = owner + request id.
    readonly requests = new Map<string, { path: string; fingerprint: string; status: number; conversationId: string }>();
    // Direct Conversations started by accepting a user_requested event (8.10).
    readonly acceptances = new Map<string, string>();

    create(owner: Owner, protocolVersion: string, parentId?: string): Conversation {
        const id = `cnv_${randomBytes(9).toString("base64url")}`;
        const emitter = new EventEmitter();
        emitter.setMaxListeners(100);
        const c: Conversation = {
            id, owner, accountId: undefined, protocolVersion, parentId, directId: undefined, userRequestedEventId: undefined,
            events: [], working: 0, handoff: "none", responder: "agent", closed: false, context: {},
            handoffId: undefined, operator: undefined, queue: Promise.resolve(), emitter, seq: 0,
        };
        this.conversations.set(id, c);
        return c;
    }

    add(c: Conversation, event: Omit<ConvEvent, "id" | "created_at"> & Record<string, unknown>): ConvEvent {
        c.seq += 1;
        const e = { id: `evt_${c.id.slice(4)}_${c.seq}`, created_at: new Date().toISOString(), ...event } as ConvEvent;
        c.events.push(e);
        c.emitter.emit("change");
        return e;
    }

    // 8.7: every change to handoff, responder or closed adds a state event with all three.
    setState(c: Conversation, patch: Partial<Pick<Conversation, "handoff" | "responder" | "closed">>): void {
        const before = `${c.handoff}|${c.responder}|${c.closed}`;
        Object.assign(c, patch);
        if (`${c.handoff}|${c.responder}|${c.closed}` !== before)
            this.add(c, { type: "state", handoff: c.handoff, responder: c.responder, closed: c.closed });
    }

    setWorking(c: Conversation, delta: number): void {
        c.working = Math.max(0, c.working + delta);
        c.emitter.emit("change");
    }

    clear(): void {
        this.conversations.clear();
        this.requests.clear();
        this.acceptances.clear();
    }
}

// Company message IDs (8.2): chosen by the Company, unique, within the ID alphabet and length.
export function companyMessageId(c: Conversation): string {
    return `msg_${c.id.slice(4)}_${c.seq + 1}`;
}

export function readState(c: Conversation) {
    return { working: c.working > 0 && !c.closed, handoff: c.closed ? "none" : c.handoff, responder: c.responder, closed: c.closed };
}
