// Engine backed by the Anthropic Messages API with tool use, over plain fetch (no SDK: one
// endpoint, and the request body stays visible and testable). The API key comes only from the
// environment and travels only in the x-api-key header.
import { type AgentBrain, type BrainInput, type BrainOutput, type ChatMessage, type ToolCall, BrainError } from "./brain.ts";

type Block = Record<string, unknown>;
type Msg = { role: "user" | "assistant"; content: Block[] };

export type AnthropicOptions = { apiKey: string | undefined; workspaceId?: string; model: string; apiUrl: string; apiVersion: string; maxOutputTokens: number; fetch?: typeof fetch };

// Neutral history → Messages API turns; tool results and the next user text share one user turn.
export function toApiMessages(messages: ChatMessage[]): Msg[] {
    const out: Msg[] = [];
    const push = (role: Msg["role"], blocks: Block[]) => {
        if (!blocks.length) return;
        const last = out[out.length - 1];
        if (last?.role === role) last.content.push(...blocks);
        else out.push({ role, content: blocks });
    };
    for (const m of messages) {
        if (m.role === "user") push("user", [{ type: "text", text: m.text }]);
        else if (m.role === "tool") push("user", m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })));
        else push("assistant", [...(m.text ? [{ type: "text", text: m.text }] : []), ...(m.toolCalls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args }))]);
    }
    return out;
}

export function buildRequest(input: BrainInput, model: string, maxTokens: number): Record<string, unknown> {
    const tools = input.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input }));
    // Tools and system form the stable prefix (no ids or timestamps): one cache breakpoint at its end.
    return { model, max_tokens: maxTokens, tools, system: [{ type: "text", text: input.system, cache_control: { type: "ephemeral" } }], messages: toApiMessages(input.messages) };
}

export class AnthropicBrain implements AgentBrain {
    readonly id = "anthropic" as const;
    private opts: AnthropicOptions;

    constructor(opts: AnthropicOptions) {
        this.opts = opts;
    }

    get available(): boolean {
        return Boolean(this.opts.apiKey);
    }

    async next(input: BrainInput, signal: AbortSignal): Promise<BrainOutput> {
        if (!this.opts.apiKey) throw new BrainError("unavailable", "chiave ANTHROPIC_API_KEY non configurata");
        let res: Response;
        try {
            res = await (this.opts.fetch ?? fetch)(this.opts.apiUrl, {
                method: "POST",
                signal,
                headers: {
                    "content-type": "application/json",
                    "x-api-key": this.opts.apiKey,
                    "anthropic-version": this.opts.apiVersion,
                    // Keys not scoped to a workspace need it named (ANTHROPIC_WORKSPACE_ID).
                    ...(this.opts.workspaceId ? { "anthropic-workspace-id": this.opts.workspaceId } : {}),
                },
                body: JSON.stringify(buildRequest(input, this.opts.model, this.opts.maxOutputTokens)),
            });
        } catch (e) {
            if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError") throw new BrainError("timeout", "il modello non ha risposto in tempo");
            throw new BrainError("api", "servizio del modello non raggiungibile");
        }
        const body = (await res.json().catch(() => undefined)) as Record<string, any> | undefined;
        if (!res.ok) {
            // Only the error type and a short message: never headers or the request.
            const type = body?.error?.type ?? "errore";
            const msg = String(body?.error?.message ?? "").slice(0, 160);
            throw new BrainError("api", `HTTP ${res.status} ${type}${msg ? `: ${msg}` : ""}`);
        }
        const content = (body?.content ?? []) as Block[];
        const toolCalls: ToolCall[] = content.filter((b) => b.type === "tool_use").map((b) => ({ id: String(b.id), name: String(b.name), args: (b.input ?? {}) as Record<string, unknown> }));
        const text = content.filter((b) => b.type === "text").map((b) => String(b.text)).join("\n").trim();
        const u = body?.usage ?? {};
        return {
            text: text || undefined,
            toolCalls,
            usage: { inputTokens: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0), outputTokens: Number(u.output_tokens ?? 0), cacheReadTokens: Number(u.cache_read_input_tokens ?? 0), cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0) },
        };
    }
}
