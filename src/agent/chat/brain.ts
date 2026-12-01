// Port between the chat loop and the engine that understands Marta's words. The loop, the
// permissions, the pauses and the redaction live outside it, so every engine gets the same rules.

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
// `notice`: a sentence the code adds for the rule engine (the highlighter matched); never sent to a model.
export type ToolResult = { id: string; name: string; content: string; isError?: boolean; notice?: string };

export type ChatMessage =
    | { role: "user"; text: string }
    | { role: "assistant"; text?: string; toolCalls?: ToolCall[] }
    | { role: "tool"; results: ToolResult[] };

export type ToolSpec = { name: string; description: string; input: Record<string, unknown> };

// What the engine may know about the brand: public, from poppy.json, never a credential.
export type BrandProfile = { name: string; domain: string };

export type BrainInput = { system: string; profile: BrandProfile; tools: ToolSpec[]; messages: ChatMessage[] };
// inputTokens: every input token, cached or not; cacheReadTokens and cacheWriteTokens: the part of
// it read from or written to the prompt cache.
export type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type BrainOutput = { text?: string; toolCalls: ToolCall[]; usage?: Usage };

export interface AgentBrain {
    readonly id: "anthropic" | "rules";
    next(input: BrainInput, signal: AbortSignal): Promise<BrainOutput>;
}

export class BrainError extends Error {
    readonly kind: "unavailable" | "timeout" | "api" | "invalid";
    constructor(kind: BrainError["kind"], message: string) {
        super(message);
        this.kind = kind;
    }
}
