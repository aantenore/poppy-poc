# Poppy feedback

### Ambiguous: idempotency of API POSTs

- Date: 2026-11-23
- Section: [7](https://personalagentprotocol.org/docs/1.0/spec#apis), [8.3](https://personalagentprotocol.org/docs/1.0/spec#sending-messages)
- What happened: 8.3 defines request IDs and `request_id_conflict` for conversations only. The example in section 7 sends `Idempotency-Key` on an API POST without saying which semantics apply.
- What we did: `Idempotency-Key` with the draft's semantics on OpenAPI operations.
- Suggestion: say in section 7 whether API idempotency is left to the draft header or to each API.

### Kit: local issuer and private-address client metadata

- Date: 2026-11-23
- Section: Kit: validate/README.md
- What happened: the README assumes a local issuer refuses client metadata on loopback addresses, so `assertion.*` checks need manual registration. Section 3 also allows connecting to such addresses when "configured to on purpose".
- What we did: the local issuer allows private addresses only for hosts listed in its configuration.
- Suggestion: mention this option next to manual registration.

