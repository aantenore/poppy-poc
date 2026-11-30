# Mappa requisiti → codice e test

Sezioni della spec Poppy 1.0. Il PoC espone l'API OpenAPI e un server MCP con la sola ricerca nel catalogo senza account (D68): le altre interfacce sono state tolte dalla demo (D63) e le loro righe non compaiono. "Validatore" = check del kit (`make validate`), id tra parentesi.

| Requisito | Sezione | Codice | Test |
| --- | --- | --- | --- |
| `poppy.json` al well-known, `organization.domain` = host servente, campi | §3, §3.1 | `src/gateway/documents.ts` | Validatore (`discovery.*`) |
| Protected resource metadata con `resource` esatto e issuer | §3.2 | `src/gateway/documents.ts` | Validatore (`metadata.*`) |
| Metadati RFC 8414, `protected_resources` con tutti i domini, `revocation_endpoint`, `refresh_token` | §3.2 | `src/login/provider.ts`, `src/login/main.ts` | Validatore (`metadata.*`) |
| Stesso issuer e stessi scope su domini diversi | §3.2 | `config/aurora.json` | Validatore (`metadata.same-issuer`, `metadata.same-auth`) |
| Scope descritti, `scope_hints` con entrambi i campi | §4.7 | `config/aurora.json`, `src/gateway/documents.ts` | Validatore (`metadata.scopes-described`) |
| `client_id` = URL del client metadata document, fetch senza redirect, `jwks_uri`/`redirect_uris` sullo stesso dominio | §4.1, §5.3 | `src/shared/client-metadata.ts`, `src/shared/safe-fetch.ts`, `src/login/provider.ts` | Validatore (`session.*`, `assertion.*`) |
| Assertion ES256/PS384, `aud` = issuer stringa, ≤ 5 min, `jti` non riusato | §4.1 | `src/login/provider.ts` | Validatore (`assertion.*`) |
| Indirizzi privati solo se configurati | §3 | `src/shared/safe-fetch.ts`, `src/login/provider.ts` | — |
| Session JWT: `typ`, ES256, delega in `poppy_dlg`, `kid` thumbprint, claims, `htm`/`htu`, `iat`, `ath` | §5.2, §5.3 | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validatore (`session.*`) |
| Deleghe: ES256/PS384, `typ`, `iss`, scadenza, ≤ 24 h, cache per hash | §5.2 Delegated keys | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validatore |
| Replay `jti` rifiutato | §5.3 | `src/shared/session-verify.ts` (`JtiCache`) | `test/session-verify.test.ts` |
| `Poppy-Version` → `version_unsupported` | §3.4 | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validatore (`session.version-*`) |
| Session per `client_id`+`sid`+User ID, `session_ended`, `sid` con altro User ID rifiutato | §5.3, §5.5 | `src/gateway/session-store.ts` | `test/session-store.test.ts` |
| Token: 401 `invalid_token` in `WWW-Authenticate`, `client_id` del token = `iss`, mai da URL | §5.3, §5.6, §7 | `src/gateway/app.ts`, `src/gateway/tokens.ts` | Validatore (`token.*`) |
| 429 con `Retry-After` | §5.6 | `src/shared/rate-limit.ts`, `src/gateway/app.ts` | — |
| Segreti fuori dai log | §10.2 | `src/shared/log.ts` | Controllo manuale dei log (M1) |
| `apis` con OpenAPI 3.1 e MCP, `web: {}` senza `browser_session_endpoint` | §3.1, §6, §7 | `src/gateway/documents.ts`, `src/gateway/routes/api.ts` | Validatore (`openapi.*`), `test/gateway/mcp.test.ts`, `test/e2e/chat.test.ts` |
| Server MCP Streamable HTTP stateless, stesse funzioni dell'OpenAPI, Session header verificato, chiamate senza account | §7 | `src/gateway/routes/mcp.ts`, `src/gateway/routes/api.ts` | `test/gateway/mcp.test.ts`, validatore (`mcp.no-token`) |
| MCP: metadati della risorsa con `resource` = `url` e issuer in `authorization_servers`; solo token emessi per il suo `url`, `invalid_token` con `resource_metadata` | §4.5, §7 | `src/gateway/documents.ts`, `src/gateway/routes/mcp.ts`, `src/gateway/app.ts` | `test/gateway/mcp.test.ts`, validatore (`mcp.metadata`, `mcp.authorization-servers`, `mcp.invalid-token`) |
| PA: client MCP con Session header su ogni messaggio, senza token (il token di gruppo non vale al server MCP) | §5.2, §7 | `src/agent/poppy-client.ts`, `src/agent/chat/poppy-runtime.ts` | `test/chat/poppy-runtime.test.ts` |
| API accettano Session header, nessun cookie, errori token in `WWW-Authenticate` | §5.6, §7 | `src/gateway/app.ts`, `src/gateway/routes/api.ts` | Validatore, `test/e2e/chat.test.ts` |
| PA: discovery con redirect HTTPS, path esatto, `organization.domain`, issuer da PRM, `issuer` e `protected_resources` nei metadati | §3, §3.2 | `src/agent/discovery.ts` | `test/e2e/chat.test.ts` |
| PA: User ID per Company, delega per User ID, `sid` casuale, Session JWT per richiesta | §5.1, §5.2 | `src/agent/identity.ts`, `src/agent/poppy-client.ts`, `src/agent/signer.ts` | `test/e2e/chat.test.ts`, validatore (lato Company) |
| PA: client metadata document e JWKS | §4.1 | `src/agent/identity.ts`, `src/agent/main.ts` | `test/e2e/chat.test.ts` (verificati dal gateway) |
| Contesto interno firmato, scope ricontrollati nei servizi | guide "Internal services" | `src/shared/internal-auth.ts`, `src/services/kit.ts` | `test/internal-auth.test.ts` |
| Direct Sign-In: PKCE S256, PAR, `prompt=consent`, `iss` nel redirect, scambio del codice con assertion | §4.2 | `src/login/provider.ts`, `src/login/interactions.ts`, `src/agent/oauth.ts` | `test/e2e/chat.test.ts` |
| Consenso: mai più scope del richiesto, almeno uno, nome e dominio del PA, avviso | §4.7, §10.8 | `src/login/interactions.ts` | `test/e2e/chat.test.ts` |
| `scope` obbligatorio, scope sconosciuti → `invalid_scope` | §4.7 | `src/login/main.ts` | Controllo manuale (curl su PAR) |
| Refresh token da ogni accesso, rotazione, `scope` ridotto, `resource` | §4.4, §4.5 | `src/login/provider.ts`, `src/agent/oauth.ts` | — |
| Nuovo accesso con tutti gli scope ancora necessari, revoca del refresh token sostituito | §4.7, §4.6 | `src/agent/oauth.ts`, `src/login/provider.ts` | `test/e2e/chat.test.ts` |
| 401 senza codice d'errore con `scope`, 403 `insufficient_scope` | §7 | `src/gateway/scopes.ts`, `src/gateway/routes/account.ts` | `test/e2e/chat.test.ts` |
| Riuso del JWT, `htm`/`htu`/`aud`/`iat` sbagliati | §5.3 | `src/shared/session-verify.ts` | `test/session-verify.test.ts` |
| User ID per Company, diverso tra PA | §5.1 | `src/agent/identity.ts` | — |
| Idempotenza delle scritture API (`Idempotency-Key`) | §11 (draft) | `src/gateway/idempotency.ts`, `src/gateway/orchestrator.ts`, `src/services/util.ts` | `test/e2e/chat.test.ts` (reso), `test/services/services.test.ts` |
| Pagine del sito senza browser: Session header verificato, mai con access token | §5.2 | `src/gateway/routes/discovery.ts` | Validatore |
| `Cache-Control: no-store` sulle risposte con accesso all'account | guide "Transport" | `src/gateway/app.ts` | — |
