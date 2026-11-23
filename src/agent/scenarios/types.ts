// Scenario contract shared by the runner, the control panel and the tests.
import type { AppConfig, Brand } from "../../shared/config.ts";
import type { AgentHttp } from "../http.ts";
import type { AgentIdentity } from "../identity.ts";
import type { CallRecord, StepRecord, Trace } from "../trace.ts";
import type { MartaBrowser } from "../browser.ts";

export type ScenarioContext = {
    config: AppConfig;
    trace: Trace;
    agent: AgentIdentity; // Demo Agent
    agentB: AgentIdentity;
    http: (identity: AgentIdentity) => AgentHttp;
    brand: (id: string) => Brand;
    // Marta's own browser, for sign-in and consent on the Company's pages.
    userBrowser: () => MartaBrowser;
    admin: AdminPort;
    // Records a step; a failed check fails the scenario but later steps still run.
    check: (title: string, ok: boolean, detail: string) => void;
};

export type Scenario = {
    id: string;
    title: string;
    priority: "MUST" | "SHOULD" | "COULD";
    summary: string;
    run: (ctx: ScenarioContext) => Promise<void>;
};

export type ScenarioResult = {
    id: string;
    title: string;
    status: "ok" | "failed";
    startedAt: string;
    durationMs: number;
    steps: StepRecord[];
    calls: CallRecord[];
    error?: string;
};

// Administration of the demo environment (reset, blocklist, fault injection, read-only views).
export interface AdminPort {
    reset(): Promise<void>;
    block(clientId: string, blocked: boolean): Promise<void>;
    paymentsTimeoutNext(n: number): Promise<void>;
    refunds(): Promise<{ refundId: string; idempotencyKey: string }[]>;
    sessions(brandId: string): Promise<unknown[]>;
    grants(): Promise<{ clientId: string; accountId: string; scopes: string[]; revokedAt?: string }[]>;
    contactCenter(available: boolean): Promise<void>;
    auditEvents(filter: { sid?: string; component?: string }): Promise<{ component: string; action: string; outcome: string; sid?: string; target?: string; detail?: string }[]>;
}
