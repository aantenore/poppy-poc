# Report del validatore

Validatore del kit Company (`vendor/implement-personal-agent-protocol/validate`), eseguito contro lo stack locale.

Comandi:

```bash
make validate MILESTONE=all
```
```bash
make validate MILESTONE=all BRAND=aurora-home.localhost
```

```bash
make validate-design
```

## Esito

| Dominio | `check --milestone all` |
| --- | --- |
| aurora-outdoor.localhost | 124 passati, 0 falliti, 0 avvisi, 9 saltati |
| aurora-home.localhost | 124 passati, 0 falliti, 0 avvisi, 9 saltati |

Nessun errore bloccante: exit code 0 su entrambi i domini.

### Controlli saltati e perché

| Controllo | Motivo del validatore | Nota |
| --- | --- | --- |
| `discovery.supported-versions` | poppy.json lists no supported_versions. | Un solo protocollo servito (1.0). |
| `discovery.versions-same-company` | poppy.json lists no supported_versions. | Come sopra. |
| `discovery.extension-names` | poppy.json lists no extensions. | Nessuna estensione. |
| `metadata.device-authorization-endpoint` | grant_types_supported doesn't include urn:ietf:params:oauth:grant-type:device_code. | Device Sign-In fuori ambito. |
| `metadata.mediated-grant` | poppy.json doesn't list Mediated Sign-In version 1. | Mediated Sign-In fuori ambito. |
| `mediated.unknown-sign-in` | poppy.json doesn't list Mediated Sign-In version 1. | Come sopra. |
| `tasks.skill-index` | The tasks response has no skill_index. | `skill_index` facoltativo (§9.4), non pubblicato. |
| `feedback.alternative-references` | The report got no alternative to check. | Il feedback risponde 202 senza alternativa. |
| `conversations.sse-last-event-id` | The Company doesn't stream events. | Streaming facoltativo (§8.6), non offerto. |

### Avanzamento rispetto al design (`check --design plan/design.md`)

```
Summary
  1. Foundation             61 passed, 0 failed, 0 warnings, 4 skipped
  2. Interfaces             62 passed, 0 failed, 0 warnings, 3 skipped
  3. Sign-in and accounts   0 passed, 0 failed, 0 warnings, 2 skipped
  4. Extensions             1 passed, 0 failed, 0 warnings, 0 skipped

Progress against the design
  interface openapi            live and passing
  interface mcp                live and passing
  interface conversations      live and passing
  interface web                live and passing
  sign-in direct               live, not checked by this version
```

Il validatore non verifica sign-in, scope sui canali autenticati, passaggio a persona e Direct Conversation (README del kit). Sono coperti da:
- i test degli scenari: S3, S4, S5, S6, S7, S8 e S9 in `test/e2e/`, eseguiti con `make e2e`;
- `docs/checklist.md`.

## Bozza del report di implementazione (`validate report`)

Generata dal kit da `plan/design.md`, `plan/feedback.md` e dall'ultima esecuzione. Non è stata inviata: la decisione di pubblicarla resta all'utente.

# Implementation report (draft)

> Review this draft before filing it. It leaves out hostnames (your domains are replaced with example.com), tokens, credentials, and anything about real users, but check that nothing sensitive is left in your feedback notes.

## You implemented it as

A company

## What you implemented

Interfaces: openapi, mcp, conversations, web
Sign-in: direct
Planned milestones: foundation, interfaces, sign-in

## Milestones completed (validator results)

1. Foundation: passing (61 passed, 0 failed, 0 warnings, 4 skipped)
2. Interfaces: passing (62 passed, 0 failed, 0 warnings, 3 skipped)
3. Sign-in and accounts: not checked (0 passed, 0 failed, 0 warnings, 2 skipped)
4. Extensions: passing (1 passed, 0 failed, 0 warnings, 0 skipped)

## What didn't work or was hard

### Ambiguous: idempotency of API POSTs

- Date: 2026-11-23
- Section: [7](https://personalagentprotocol.org/docs/1.0/spec#apis), [8.3](https://personalagentprotocol.org/docs/1.0/spec#sending-messages)
- What happened: 8.3 defines request IDs and `request_id_conflict` for conversations only. The example in section 7 sends `Idempotency-Key` on an API POST without saying which semantics apply.
- What we did: `Idempotency-Key` with the draft's semantics on OpenAPI operations; `request_id_conflict` only in conversations.
- Suggestion: say in section 7 whether API idempotency is left to the draft header or to each API.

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

## What worked well

(Fill in.)

## Feedback on the kit

### Kit: local issuer and private-address client metadata

- Date: 2026-11-23
- Section: Kit: validate/README.md
- What happened: the README assumes a local issuer refuses client metadata on loopback addresses, so `assertion.*` checks need manual registration. Section 3 also allows connecting to such addresses when "configured to on purpose".
- What we did: the local issuer allows private addresses only for hosts listed in its configuration.
- Suggestion: mention this option next to manual registration.
