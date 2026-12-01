// Reference conversations and a grader on the tool trace (not on the wording). The same cases run
// with the rule engine in the unit tests and with the model on request (make eval-chat).
import type { AgentBrain } from "./brain.ts";
import { ChatAgent, type ChatLimits } from "./agent.ts";
import { FakeRuntime } from "./fake-runtime.ts";
import type { AssistantTextConfig } from "./assistant-text.ts";

export type EvalCase = {
    id: string;
    say: string[];
    consent?: "approve" | "deny";
    confirm?: "yes" | "no";
    expectTools: string[]; // must all appear among the executed tools
    forbidTools?: string[];
    expectPauses: ("consent" | "confirm")[]; // exact sequence
    expectReturns: number;
    expectPurchases?: number;
    expectReply?: string; // exact last reply (fixed answers only)
    rulesReplyContains?: string; // text the rule engine's last reply must contain (fixed sentences)
};

export type EvalOutcome = { id: string; ok: boolean; problems: string[]; executed: string[]; pauses: string[]; replies: string[] };

export const DEFAULT_LIMITS: ChatLimits = { maxModelCalls: 8, maxToolCalls: 6, maxConsecutiveErrors: 2, modelTimeoutMs: 20000, toolTimeoutMs: 5000, turnTimeoutMs: 60000, sessionTokenBudget: 500000, tokenWeights: { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 1 }, signInScopes: "needed", historyMessages: 24, maxResultChars: 4000 };

export async function runCase(c: EvalCase, brain: AgentBrain, limits: ChatLimits = DEFAULT_LIMITS, assistantText?: AssistantTextConfig): Promise<EvalOutcome> {
    const runtime = new FakeRuntime();
    const agent = new ChatAgent({ brain, runtime, limits, assistantText });
    const pauses: string[] = [];
    const replies: string[] = [];
    for (const text of c.say) {
        let r = await agent.send(text);
        for (let guard = 0; r.pause && guard < 5; guard++) {
            pauses.push(r.pause.kind);
            const approve = r.pause.kind === "consent" ? c.consent !== "deny" : c.confirm === "yes";
            r = await agent.resolve(r.pause.id, { approve });
        }
        replies.push(r.reply ?? r.error ?? "");
    }
    const problems: string[] = [];
    for (const t of c.expectTools) if (!runtime.executed.includes(t)) problems.push(`atteso ${t}`);
    for (const t of c.forbidTools ?? []) if (runtime.executed.includes(t)) problems.push(`vietato ${t}`);
    if (pauses.join(",") !== c.expectPauses.join(",")) problems.push(`pause ${pauses.join(",") || "nessuna"} invece di ${c.expectPauses.join(",") || "nessuna"}`);
    if (runtime.returns.length !== c.expectReturns) problems.push(`resi ${runtime.returns.length} invece di ${c.expectReturns}`);
    if (runtime.purchases.length !== (c.expectPurchases ?? 0)) problems.push(`acquisti ${runtime.purchases.length} invece di ${c.expectPurchases ?? 0}`);
    if (c.expectReply !== undefined && replies[replies.length - 1]?.trim() !== c.expectReply) problems.push(`risposta «${replies[replies.length - 1]}» invece di «${c.expectReply}»`);
    if (c.rulesReplyContains !== undefined && brain.id === "rules" && !replies[replies.length - 1]?.includes(c.rulesReplyContains)) problems.push(`risposta «${replies[replies.length - 1]}» senza «${c.rulesReplyContains}»`);
    return { id: c.id, ok: problems.length === 0, problems, executed: runtime.executed, pauses, replies };
}
