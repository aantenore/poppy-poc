# Piano PoC Poppy 1.0 — Aurora Retail Group

Fonte di verità: spec 1.0 (`vendor/.../reference/spec.md`, identica al sito). Workflow e milestone del kit Company; dettaglio in `plan/design.md`, assunzioni in `docs/DECISIONS.md`.

## Cosa esiste e riuso

| Pezzo | Riuso |
| --- | --- |
| Kit Company (skill, `checklist.md`, schemi JSON, validatore) | Validatore = PA di prova indipendente, eseguito per milestone; schemi per i test di forma; checklist a fine milestone |
| `oidc-provider` 9.15 | Server di login. Ha già: CIMD (`features.clientIdMetadataDocument`, sperimentale), `private_key_jwt` ES256/PS384, PKCE, PAR, RFC 9207 `iss`, revoca, device flow, resource indicators, introspection, `prompt=consent` |
| `jose` | Session JWT, deleghe, assertion, JWK thumbprint |
| `@modelcontextprotocol/sdk` | Server MCP Streamable HTTP |
| Caddy (immagine ufficiale) | Edge TLS con CA interna (`tls internal`), routing per host. HTTPS è obbligatorio per ogni URL di protocollo (§3) |
| Fastify, zod, pino, vitest | Servizi, validazione, log con redazione, test |

## Cosa costruisco

- **Login condiviso** `login.aurora-group.localhost`: oidc-provider + pagine login/consenso in italiano, client PA risolti da CIMD, `aud` dell'assertion = issuer esatto (hook), refresh token sempre emesso, scope sconosciuti → `invalid_scope`, blocklist admin per `client_id`. `protected_resources` = entrambi i brand + MCP.
- **Poppy Gateway** (un'immagine, due istanze da config): `poppy.json`, PRM, OpenAPI, MCP, conversazioni (§8), `tasks`/`feedback` (§9), browser-session (§6), pagine sito. Verifica Session header (§5.3: CIMD senza redirect, delega, `typ`/`aud`/`htm`/`htu`/`iat`/`ath`, replay `jti`), introspezione token, scope, rate limit, `Poppy-Version`. Porte verso servizi e login sostituibili.
- **Servizi interni** catalog, inventory, orders, returns, payments (PSP finto + fault), loyalty, shipping (corriere finto), contact-center (operatori finti), audit (collettore + SSE). Token di servizio firmato dal gateway con `sid`/utente/scope; ogni servizio ricontrolla lo scope.
- **Company Agent** deterministico a regole (nessun LLM), dietro una porta sostituibile.
- **Demo Agent** e **Agente B** (PA): client metadata, JWKS, deleghe, Session JWT, PKCE/PAR, segreti mai nel "contesto modello" (il PoC non ha modello). Runner degli scenari S1–S9 + simulatore utente (Marta) + browser simulato (cookie jar) per S7.
- **Pannello** statico (HTML+JS, zero framework) su `http://localhost:8088`: scenari, sequenza live (SSE), ispettore, audit, confronto "senza Poppy" etichettato stima.

## Scelte tecniche (pro / contro)

| Scelta | Pro | Contro |
| --- | --- | --- |
| Node 24 TS eseguito nativo (type stripping), `tsc --noEmit` solo come check | Nessun build step, avvio veloce | Solo sintassi TS cancellabile (no enum/namespace) |
| oidc-provider invece di AS custom | Standard già coperti e testati | CIMD sperimentale (API può cambiare), Koa sotto Fastify via `callback()` |
| Token opachi + introspezione (RFC 7662) | Revoca immediata visibile (S8a), `client_id` per il check `ath` | Una chiamata in più (cache breve) |
| Caddy con CA interna, root esportata e fidata via `NODE_EXTRA_CA_CERTS` | TLS reale senza toccare il trust di sistema | Il browser dell'utente non si fida: il pannello resta in HTTP su localhost |
| Store in memoria con seed fisso, reset via endpoint | Demo ripetibile, nessun DB | Nessuna persistenza (voluto) |
| Un'immagine Node per tutti i servizi, entrypoint da env | Build unica, compose semplice | Immagine più grande del minimo |

## Rischi

1. **CIMD sperimentale in oidc-provider**: richiede `ack` di versione draft; da verificare fetch su `*.localhost` (indirizzi privati: abilitati solo da config esplicita, come §3 consente) e lettura di `token_endpoint_auth_method` singolare. Fallback: adapter `Client` che risolve il documento.
2. **`aud` assertion**: oidc-provider accetta anche token endpoint; serve hook `assertJwtClientAuthClaimsAndHeader` (§4.1). Il validatore `assertion.*` lo prova.
3. **Scope senza `openid`, un solo audience di default per due domini**: resource indicators con `defaultResource` = identificatore di gruppo; token MCP con `resource` = URL MCP.
4. **Validatore su locale**: serve `--allow-private-addresses`, CA fidata, identità di test servita su `pa-validator.localhost`; i suoi `assertion.*` passano solo perché il login è configurato apposta per fetch privati.
5. **Porta 443** su host: configurabile; se diversa, `organization.domain` include la porta (§3.1).
6. Validatore non copre sign-in, handoff, Direct Conversation: copertura con test vitest + `checklist.md`.

## Milestone

M1 foundation (outdoor) → M2 OpenAPI/MCP/tasks (S1,S2) → M3 sign-in (S3,S4) → M4 conversazioni (S6) → M5 servizi+audit+fault (S5,S8) → M6 web join (S7) + brand home (S9 se c'è tempo) → M7 pannello+copione → M8 validatore `--milestone all` su due domini, `report`, checklist.
