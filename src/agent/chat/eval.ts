// Runs the reference conversations (test/chat/cases.json) against the model, once per case, with
// the in-memory runtime: no stack needed. It costs model calls, so it runs only on request.
//   make eval-chat            all cases
//   make eval-chat CASE=return  only cases whose id contains "return"
import { readFileSync } from "node:fs";
import { loadConfig } from "../../shared/config.ts";
import { AnthropicBrain } from "./anthropic-brain.ts";
import { DEFAULT_LIMITS, runCase, type EvalCase } from "./eval-cases.ts";
import { RulesBrain } from "./rules-brain.ts";

const config = loadConfig();
const filter = process.argv[2] ?? "";
const useRules = process.env.CHAT_BRAIN === "rules";
const c = config.chat;
const brain = useRules
    ? new RulesBrain()
    : new AnthropicBrain({ apiKey: process.env.ANTHROPIC_API_KEY || undefined, workspaceId: process.env.ANTHROPIC_WORKSPACE_ID || undefined, model: c.model, apiUrl: c.apiUrl, apiVersion: c.apiVersion, maxOutputTokens: c.maxOutputTokens });
const cases = (JSON.parse(readFileSync(new URL("../../../test/chat/cases.json", import.meta.url), "utf8")) as EvalCase[]).filter((x) => x.id.includes(filter));

let failed = 0;
for (const k of cases) {
    const out = await runCase(k, brain, { ...DEFAULT_LIMITS, modelTimeoutMs: c.modelTimeoutMs }, c.assistantText);
    if (!out.ok) failed++;
    console.log(`${out.ok ? "ok  " : "FAIL"} ${k.id}  strumenti: ${out.executed.join(", ") || "-"}  pause: ${out.pauses.join(", ") || "-"}${out.ok ? "" : `  → ${out.problems.join("; ")}`}`);
    if (!out.ok) console.log(`     risposte: ${out.replies.join(" / ").slice(0, 300)}`);
}
console.log(`${cases.length - failed}/${cases.length} cases passed with the ${brain.id} engine${useRules ? "" : ` (${c.model})`}`);
process.exit(failed ? 1 : 0);
