import type { Scenario } from "./types.ts";
import { s1 } from "./s1-discovery.ts";
import { s2 } from "./s2-anonymous.ts";
import { s3 } from "./s3-guided-refusal.ts";
import { s4 } from "./s4-consent.ts";
import { s5 } from "./s5-return.ts";
import { s6 } from "./s6-handoff.ts";
import { s7 } from "./s7-web.ts";
import { s8 } from "./s8-abuse.ts";
import { s9 } from "./s9-two-agents.ts";

export const scenarios: Scenario[] = [s1, s2, s3, s4, s5, s6, s7, s8, s9];
