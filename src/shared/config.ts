// Loads the group configuration (config/aurora.json) and applies environment overrides.
// Every host, port, scope, lifetime and limit used by the services comes from here.
import { readFileSync } from "node:fs";
import { z } from "zod";

const ScopeHints = z.object({
    changes: z.enum(["none", "reversible", "irreversible"]),
    personal_data: z.boolean(),
});

const ConfigFile = z.object({
    protocolVersion: z.string().regex(/^\d+\.\d+$/),
    group: z.object({
        name: z.string(),
        issuerHost: z.string(),
        defaultAudience: z.string(),
    }),
    brands: z
        .array(
            z.object({
                id: z.string(),
                host: z.string(),
                name: z.string(),
                description: z.string(),
                // Interfaces listed in poppy.json: the OpenAPI API always, the MCP server if named.
                interfaces: z.array(z.enum(["openapi", "mcp"])).default(["openapi"]),
            }),
        )
        .min(1),
    scopes: z.record(z.string(), z.object({ description: z.string(), hints: ScopeHints.optional() })),
    session: z.object({
        iatWindowSeconds: z.number().int().positive(),
        maxDelegationSeconds: z.number().int().positive().max(86400),
        sessionIdleSeconds: z.number().int().positive(),
        endedSessionMemorySeconds: z.number().int().positive(),
    }),
    tokens: z.object({
        accessTokenSeconds: z.number().int().positive(),
        refreshTokenSeconds: z.number().int().positive(),
        introspectionCacheSeconds: z.number().int().nonnegative(),
    }),
    rateLimit: z.object({
        windowSeconds: z.number().int().positive(),
        maxRequestsPerClient: z.number().int().positive(),
        maxNewSessionsPerClient: z.number().int().positive(),
    }),
    fetch: z.object({
        timeoutMs: z.number().int().positive(),
        maxBytes: z.number().int().positive(),
        cacheMinSeconds: z.number().int().nonnegative(),
        cacheMaxSeconds: z.number().int().positive(),
    }),
    clients: z.object({ blocked: z.array(z.string()) }),
    internal: z.object({
        tokenSeconds: z.number().int().positive(),
        services: z.record(z.string(), z.string()),
        gatewayJwks: z.record(z.string(), z.string()),
        requestTimeoutMs: z.number().int().positive(),
    }),
    agents: z.array(z.object({ id: z.string(), host: z.string(), name: z.string(), delegationSeconds: z.number().int().positive().max(86400) })),
    orchestration: z.object({
        refundAttempts: z.number().int().positive(),
        retryBackoffMs: z.number().int().nonnegative(),
        idempotencyKeySeconds: z.number().int().positive(),
    }),
    // Chat with the Personal Agent: model engine and limits (env CHAT_MODEL overrides the model).
    chat: z.object({
        defaultBrain: z.enum(["anthropic", "rules"]),
        // "all": the first sign-in asks every account scope the chat's tools use (Marta can untick);
        // "needed": only what the action requires.
        signInScopes: z.enum(["all", "needed"]),
        // Light scopes (reversible, no personal data) are asked on their own: a sign-in for them alone
        // doesn't bundle the other account scopes, which come at the first consequential action.
        lightScopes: z.array(z.string()).default([]),
        // Channel of the catalogue search: the OpenAPI API or the MCP server (if the shop offers it).
        catalogChannel: z.enum(["openapi", "mcp"]).default("openapi"),
        // Channel of the order history: the OpenAPI API or the MCP server, with a token for it alone.
        ordersChannel: z.enum(["openapi", "mcp"]).default("openapi"),
        model: z.string(),
        apiUrl: z.string().url(),
        apiVersion: z.string(),
        // Per turn (Marta's message up to the final line): model calls, tool attempts including
        // invalid ones and pauses, consecutive errors, agent time (waiting for Marta excluded).
        maxModelCalls: z.number().int().positive(),
        maxToolCalls: z.number().int().positive(),
        maxConsecutiveErrors: z.number().int().positive(),
        modelTimeoutMs: z.number().int().positive(),
        toolTimeoutMs: z.number().int().positive(),
        turnTimeoutMs: z.number().int().positive(),
        maxOutputTokens: z.number().int().positive(),
        // Per chat session, weighted by cost (tokenWeights): cache reads count far less than new input.
        sessionTokenBudget: z.number().int().positive(),
        tokenWeights: z.object({ input: z.number().nonnegative(), cacheWrite: z.number().nonnegative(), cacheRead: z.number().nonnegative(), output: z.number().nonnegative() }),
        // One demo run per panel window: its own chat, Session, tokens and diagram. Runs with no open
        // window expire after idleSeconds; at most maxRuns at a time. trackedRequests: per run, how many
        // recent request ids are kept to attribute the Company's audit events that carry no sid.
        runs: z.object({ maxRuns: z.number().int().positive(), idleSeconds: z.number().int().positive(), trackedRequests: z.number().int().positive() }),
        historyMessages: z.number().int().positive(),
        maxResultChars: z.number().int().positive(),
        suggestions: z.array(z.string()),
        // Highlighter for text in the shop's content written for AI assistants: case-insensitive
        // regular expressions and the words shown. It points the text out; it protects nothing.
        assistantText: z
            .object({
                patterns: z.array(
                    z.string().refine((p) => {
                        try {
                            new RegExp(p, "giu");
                            return true;
                        } catch {
                            return false;
                        }
                    }, "invalid regular expression"),
                ),
                label: z.string(),
                notes: z.object({ noAction: z.string(), confirm: z.string(), consent: z.string(), other: z.string() }),
                rulesReply: z.string(),
            })
            .optional(),
    }),
});

export type ConfigFile = z.infer<typeof ConfigFile>;
export type Brand = ConfigFile["brands"][number] & { origin: string; domain: string };

export type AppConfig = ConfigFile & {
    edgePort: number;
    issuer: string;
    brandsResolved: Brand[];
    // Host patterns ("*.localhost") the services may reach on loopback or private addresses.
    // Spec section 3 allows this only when configured on purpose.
    allowPrivateHosts: string[];
};

// `host[:port]`, with the port only when it isn't 443 (spec 3.1).
export function hostWithPort(host: string, port: number): string {
    return port === 443 ? host.toLowerCase() : `${host.toLowerCase()}:${port}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
    const path = env.CONFIG_PATH ?? new URL("../../config/aurora.json", import.meta.url).pathname;
    const file = ConfigFile.parse(JSON.parse(readFileSync(path, "utf8")));
    const edgePort = Number(env.EDGE_PORT ?? 443);
    if (!Number.isInteger(edgePort) || edgePort <= 0) throw new Error("EDGE_PORT must be a port number");
    const issuer = `https://${hostWithPort(file.group.issuerHost, edgePort)}`;
    const brandsResolved = file.brands.map((b) => {
        const domain = hostWithPort(b.host, edgePort);
        return { ...b, domain, origin: `https://${domain}` };
    });
    // Internal URLs can be overridden per service, e.g. SERVICE_URL_CATALOG=http://localhost:4001.
    for (const name of Object.keys(file.internal.services)) {
        const override = env[`SERVICE_URL_${name.toUpperCase().replace(/-/g, "_")}`];
        if (override) file.internal.services[name] = override;
    }
    const allowPrivateHosts = (env.ALLOW_PRIVATE_HOSTS ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    if (env.CHAT_MODEL) file.chat.model = env.CHAT_MODEL;
    return { ...file, edgePort, issuer, brandsResolved, allowPrivateHosts };
}

export function brandById(config: AppConfig, id: string): Brand {
    const brand = config.brandsResolved.find((b) => b.id === id);
    if (!brand) throw new Error(`Unknown brand "${id}"`);
    return brand;
}
