// The demo environment shared by the chat: HTTP clients that record into the trace, Marta's
// browser, the Personal Agent's identity and the reset back to the seeded state.
import type { AppConfig } from "../shared/config.ts";
import { AgentHttp } from "./http.ts";
import type { AgentIdentity } from "./identity.ts";
import type { Trace } from "./trace.ts";
import type { AdminPort } from "./admin.ts";
import { MartaBrowser } from "./browser.ts";

export class Environment {
    private config: AppConfig;
    private agents: Record<string, AgentIdentity>;
    private labels: Map<string, string>;
    private admin: AdminPort;
    private userPassword: string;
    // Marta's username on Aurora's login page (from the seed); her password never leaves this object.
    readonly userName: string;

    constructor(config: AppConfig, agents: Record<string, AgentIdentity>, labels: Map<string, string>, admin: AdminPort, userName: string, userPassword: string) {
        this.userName = userName;
        this.config = config;
        this.agents = agents;
        this.labels = labels;
        this.admin = admin;
        this.userPassword = userPassword;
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
        return new MartaBrowser(this.httpFor(trace, "Browser di Marta"), this.userName, this.userPassword);
    }

    agent(id: string): AgentIdentity | undefined {
        return this.agents[id];
    }

    // One chat turn or reset at a time: they share the same services.
    private lock: Promise<unknown> = Promise.resolve();
    exclusive<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.lock.then(fn, fn);
        this.lock = next.catch(() => undefined);
        return next;
    }

    reset(): Promise<void> {
        return this.exclusive(async () => {
            await this.admin.reset();
            for (const a of Object.values(this.agents)) a.reset();
        });
    }
}
