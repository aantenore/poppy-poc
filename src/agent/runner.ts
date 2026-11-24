// Runs scenarios and keeps their results for the control panel.
import type { AppConfig } from "../shared/config.ts";
import { brandById } from "../shared/config.ts";
import { AgentHttp } from "./http.ts";
import type { AgentIdentity } from "./identity.ts";
import { Trace, type CallRecord } from "./trace.ts";
import type { AdminPort, Scenario, ScenarioResult } from "./scenarios/types.ts";
import { MartaBrowser } from "./browser.ts";

export class ScenarioRunner {
    private config: AppConfig;
    private agents: Record<string, AgentIdentity>;
    private scenarios: Scenario[];
    private labels: Map<string, string>;
    readonly results = new Map<string, ScenarioResult>();
    onCall?: (scenarioId: string, call: CallRecord) => void;

    private admin: AdminPort;
    private userPassword: string;

    constructor(config: AppConfig, agents: Record<string, AgentIdentity>, scenarios: Scenario[], labels: Map<string, string>, admin: AdminPort, userPassword: string) {
        this.config = config;
        this.admin = admin;
        this.userPassword = userPassword;
        this.agents = agents;
        this.scenarios = scenarios;
        this.labels = labels;
    }

    httpFor(trace: Trace, identity: AgentIdentity | string): AgentHttp {
        return new AgentHttp({
            policy: { ...this.config.fetch, allowPrivateHosts: this.config.allowPrivateHosts },
            trace,
            actor: typeof identity === "string" ? identity : identity.name,
            labelFor: (host) => this.labels.get(host) ?? host,
        });
    }

    // Marta's own browser, for sign-in and consent on the Company's pages.
    userBrowser(trace: Trace): MartaBrowser {
        return new MartaBrowser(this.httpFor(trace, "Browser di Marta"), "marta", this.userPassword);
    }

    agent(id: string): AgentIdentity | undefined {
        return this.agents[id];
    }

    list() {
        return this.scenarios.map((s) => ({ id: s.id, title: s.title, priority: s.priority, summary: s.summary, last: this.results.get(s.id)?.status }));
    }

    // Scenarios share one environment: runs and resets happen one at a time.
    private lock: Promise<unknown> = Promise.resolve();
    // Also used by the chat, which shares the same environment.
    exclusive<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.lock.then(fn, fn);
        this.lock = next.catch(() => undefined);
        return next;
    }

    reset(): Promise<void> {
        return this.exclusive(() => this.resetNow());
    }

    run(id: string, opts: { reset?: boolean } = { reset: true }): Promise<ScenarioResult> {
        return this.exclusive(() => this.runNow(id, opts));
    }

    private async resetNow(): Promise<void> {
        await this.admin.reset();
        for (const a of Object.values(this.agents)) a.reset();
        this.results.clear();
    }

    // Each run starts from the seeded state, so the demo can be repeated in any order.
    private async runNow(id: string, opts: { reset?: boolean }): Promise<ScenarioResult> {
        const scenario = this.scenarios.find((s) => s.id === id);
        if (!scenario) throw new Error(`unknown scenario ${id}`);
        if (opts.reset !== false) {
            await this.admin.reset();
            for (const a of Object.values(this.agents)) a.reset();
        }
        const trace = new Trace((c) => this.onCall?.(id, c));
        let failed = false;
        const started = Date.now();
        const makeHttp = (identity: AgentIdentity | string) => this.httpFor(trace, identity);
        const ctx = {
            config: this.config,
            admin: this.admin,
            userBrowser: () => this.userBrowser(trace),
            trace,
            agent: this.agents["demo-agent"],
            agentB: this.agents["agent-b"],
            brand: (b: string) => brandById(this.config, b),
            http: (identity: AgentIdentity) => makeHttp(identity),
            check: (title: string, ok: boolean, detail: string) => {
                if (!ok) failed = true;
                trace.step(title, ok, detail);
            },
        };
        let error: string | undefined;
        try {
            await scenario.run(ctx);
        } catch (e) {
            failed = true;
            error = (e as Error).message;
            trace.step("Errore inatteso", false, error);
        }
        const result: ScenarioResult = {
            id,
            title: scenario.title,
            status: failed ? "failed" : "ok",
            startedAt: new Date(started).toISOString(),
            durationMs: Date.now() - started,
            steps: trace.steps,
            calls: trace.calls,
            error,
        };
        this.results.set(id, result);
        return result;
    }
}
