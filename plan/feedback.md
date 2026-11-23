# Poppy feedback

### Ambiguous: idempotency of API POSTs

- Date: 2026-11-23
- Section: [7](https://personalagentprotocol.org/docs/1.0/spec#apis), [8.3](https://personalagentprotocol.org/docs/1.0/spec#sending-messages)
- What happened: 8.3 defines request IDs and `request_id_conflict` for conversations only. The example in section 7 sends `Idempotency-Key` on an API POST without saying which semantics apply.
- What we did: `Idempotency-Key` with the draft's semantics on OpenAPI operations; `request_id_conflict` only in conversations.
- Suggestion: say in section 7 whether API idempotency is left to the draft header or to each API.

### Kit: local issuer and private-address client metadata

- Date: 2026-11-23
- Section: Kit: validate/README.md
- What happened: the README assumes a local issuer refuses client metadata on loopback addresses, so `assertion.*` checks need manual registration. Section 3 also allows connecting to such addresses when "configured to on purpose".
- What we did: the local issuer allows private addresses only for hosts listed in its configuration.
- Suggestion: mention this option next to manual registration.

### Gap: which scope a conversation challenge names

- Date: 2026-11-23
- Section: [8.2](https://personalagentprotocol.org/docs/1.0/spec#conversation-requests), 8.11
- What happened: a signed-out request on a conversation that already used the account is "rejected with a challenge", and section 7 says the challenge's `scope` names the scopes needed. For a conversation, nothing says which scopes those are: the ones of the last authorization event, or any scope that identifies the account.
- What we did: the challenge names the scope the Company Agent needs to read the account (the narrowest read scope).
- Suggestion: say which scopes the challenge names, or allow a challenge without `scope` here.

### Simplification: one sign-in for every resource with an off-the-shelf server

- Date: 2026-11-23
- Section: [4.5](https://personalagentprotocol.org/docs/1.0/spec#access-tokens)
- What happened: with an existing authorization server, a sign-in without `resource` only covers the default resource, and a later refresh with another `resource` fails with `invalid_target`. We had to make the authorization request register every resource offered to Personal Agents.
- What we did: the default resource of an authorization request is the list of every resource; a token request without `resource` gets the default token.
- Suggestion: the kit's token-endpoint pattern mentions this; a short example configuration for common servers would save time.
