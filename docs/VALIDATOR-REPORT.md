# Report del validatore

Validatore del kit Company (`vendor/implement-personal-agent-protocol/validate`), eseguito contro lo stack locale.

Comandi:

```bash
make validate MILESTONE=all
```
```bash
make validate-design
```

Dopo il taglio a quattro percorsi (D63) e il ritorno del server MCP con la sola ricerca nel catalogo (D68), `poppy.json` elenca `apis: [openapi, mcp]` e `web: {}`. Il validatore esegue i controlli delle interfacce che trova elencate e salta le altre.

## Esito

Dominio: `aurora-outdoor.localhost` (l'unico brand).

| Milestone | Passati | Falliti | Saltati |
| --- | --- | --- | --- |
| 1. Foundation | 58 | 0 | 7 |
| 2. Interfaces | 6 | 0 | 59 |
| 3. Sign-in and accounts | 0 | 0 | 2 |
| 4. Extensions | 0 | 0 | 1 |

Nessun controllo fallito.

### Controlli saltati e perché

| Controlli | Motivo del validatore | Nota |
| --- | --- | --- |
| `discovery.supported-versions`, `discovery.versions-same-company` | poppy.json lists no supported_versions. | Un solo protocollo servito (1.0). |
| `discovery.extension-names` | poppy.json lists no extensions. | Nessuna estensione. |
| `metadata.device-authorization-endpoint` | grant_types_supported doesn't include urn:ietf:params:oauth:grant-type:device_code. | Device Sign-In fuori ambito. |
| `metadata.same-issuer`, `metadata.same-auth` | The issuer's protected_resources lists no other domain. | Un solo dominio: il secondo brand è stato tolto. |
| `session.invalid-everywhere` | poppy.json lists no conversation, feedback, or browser-session endpoint. | Interfacce tolte dalla demo. |
| `metadata.mediated-grant`, `mediated.unknown-sign-in` | poppy.json doesn't list Mediated Sign-In version 1. | Mediated Sign-In fuori ambito. |
| `extensions.not-returned` | No conversation responses to check. | Conversazioni tolte dalla demo. |
| `tasks.*` (3), `feedback.*` (4) | poppy.json lists no tasks endpoint. | Endpoint tasks e feedback tolti dalla demo. |
| `web.*` (12) | poppy.json lists no web.browser_session_endpoint. | Join del browser tolto dalla demo; `web: {}` resta senza endpoint. |
| `conversations.*` (40) | poppy.json lists no conversation endpoint (agent.protocols with type poppy). | Conversazioni con l'assistente della Company tolte dalla demo. |

I due controlli passati nelle interfacce sono `openapi.loads` e `openapi.version`.

### Avanzamento rispetto al design (`check --design plan/design.md`)

```
Summary
  1. Foundation             58 passed, 0 failed, 7 skipped
  2. Interfaces             2 passed, 0 failed, 63 skipped
  3. Sign-in and accounts   0 passed, 0 failed, 2 skipped
```

Il validatore non verifica il sign-in e gli scope sui canali autenticati (README del kit). Sono coperti da:
- `test/e2e/chat.test.ts`, che guida i quattro percorsi (consensi, checkout, ordini, reso), eseguito con `make e2e`;
- `docs/checklist.md`.

## Bozza del report di implementazione (`validate report`)

Generata dal kit da `plan/design.md`, `plan/feedback.md` e dall'ultima esecuzione. Non è stata inviata: la decisione di pubblicarla resta all'utente.

# Implementation report (draft)

> Review this draft before filing it. It leaves out hostnames (your domains are replaced with example.com), tokens, credentials, and anything about real users, but check that nothing sensitive is left in your feedback notes.

## You implemented it as

A company

## What you implemented

Interfaces: openapi, web
Sign-in: direct
Planned milestones: foundation, interfaces, sign-in

## Milestones completed (validator results)

1. Foundation: passing (58 passed, 0 failed, 7 skipped)
2. Interfaces: passing (2 passed, 0 failed, 63 skipped)
3. Sign-in and accounts: not checked (0 passed, 0 failed, 2 skipped)

## What didn't work or was hard

### Ambiguous: idempotency of API POSTs

- Date: 2026-11-23
- Section: [7](https://personalagentprotocol.org/docs/1.0/spec#apis), [8.3](https://personalagentprotocol.org/docs/1.0/spec#sending-messages)
- What happened: 8.3 defines request IDs and `request_id_conflict` for conversations only. The example in section 7 sends `Idempotency-Key` on an API POST without saying which semantics apply.
- What we did: `Idempotency-Key` with the draft's semantics on OpenAPI operations.
- Suggestion: say in section 7 whether API idempotency is left to the draft header or to each API.

## What worked well

(Fill in.)

## Feedback on the kit

### Kit: local issuer and private-address client metadata

- Date: 2026-11-23
- Section: Kit: validate/README.md
- What happened: the README assumes a local issuer refuses client metadata on loopback addresses, so `assertion.*` checks need manual registration. Section 3 also allows connecting to such addresses when "configured to on purpose".
- What we did: the local issuer allows private addresses only for hosts listed in its configuration.
- Suggestion: mention this option next to manual registration.
