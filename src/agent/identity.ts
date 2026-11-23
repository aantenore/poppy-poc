// A Personal Agent's identity (spec 4.1) and its per-Company User IDs and delegated keys (5.1, 5.2).
import { createDelegation, generateAgentKey, randomId, type AgentKeys, type Delegation } from "./signer.ts";

export class AgentIdentity {
    readonly id: string;
    readonly name: string;
    readonly origin: string;
    readonly clientId: string;
    readonly key: AgentKeys;
    private delegationSeconds: number;
    private userIds = new Map<string, string>();
    private delegations = new Map<string, Delegation>();

    private constructor(id: string, name: string, origin: string, key: AgentKeys, delegationSeconds: number) {
        this.id = id;
        this.name = name;
        this.origin = origin;
        this.clientId = `${origin}/agent.json`;
        this.key = key;
        this.delegationSeconds = delegationSeconds;
    }

    static async create(opts: { id: string; name: string; origin: string; delegationSeconds: number }): Promise<AgentIdentity> {
        return new AgentIdentity(opts.id, opts.name, opts.origin, await generateAgentKey("ES256"), opts.delegationSeconds);
    }

    // Client metadata document, served at client_id (4.1).
    metadata(): Record<string, unknown> {
        return {
            client_id: this.clientId,
            client_name: this.name,
            jwks_uri: `${this.origin}/jwks.json`,
            redirect_uris: [`${this.origin}/oauth/callback`],
            token_endpoint_auth_method: "private_key_jwt",
        };
    }

    jwks(): { keys: unknown[] } {
        return { keys: [this.key.publicJwk] };
    }

    // One stable, opaque User ID per Company identifier, not derived from personal data (5.1).
    userIdFor(companyIdentifier: string): string {
        let id = this.userIds.get(companyIdentifier);
        if (!id) {
            id = `usr_${randomId(12)}`;
            this.userIds.set(companyIdentifier, id);
        }
        return id;
    }

    // Each delegated key signs for one User ID only (5.2).
    async delegationFor(userId: string): Promise<Delegation> {
        const d = this.delegations.get(userId);
        if (d && d.expiresAt - Date.now() > 60_000) return d;
        const fresh = await createDelegation(this.clientId, this.key, this.delegationSeconds);
        this.delegations.set(userId, fresh);
        return fresh;
    }

    reset(): void {
        this.userIds.clear();
        this.delegations.clear();
    }
}
