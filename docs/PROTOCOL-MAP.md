# Mappa requisiti → codice e test

Sezioni della spec Poppy 1.0. "Validatore" = check del kit (`make validate`), id tra parentesi.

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
| `apis` con OpenAPI 3.1 e MCP, solo interfacce attive | §3.1, §7 | `src/gateway/documents.ts`, `src/gateway/routes/api.ts` | Validatore (`openapi.*`), `test/e2e/s1-s2.test.ts` |
| API accettano Session header, nessun cookie, errori token in `WWW-Authenticate` | §5.6, §7 | `src/gateway/app.ts`, `src/gateway/routes/api.ts` | Validatore, e2e S2 |
| MCP Streamable HTTP, PRM con `resource` = `url` e issuer, `resource_metadata` nelle challenge, token solo per la sua risorsa | §4.5, §7 | `src/gateway/routes/mcp.ts`, `src/login/provider.ts` | Validatore (`mcp.*`), e2e S2 |
| `tasks.endpoint`: `excluded_tasks`, alternative con riferimenti, `feedback.endpoint` | §9, §9.1, §9.2 | `src/gateway/routes/tasks.ts`, `config/aurora.json` | Validatore (`tasks.*`), e2e S2 |
| Feedback: Session verificata, 202, `invalid_request` per testo mancante o troppo lungo | §9.3 | `src/gateway/routes/tasks.ts` | Validatore (`feedback.*`), e2e S2 |
| PA: discovery con redirect HTTPS, path esatto, `organization.domain`, issuer da PRM, `issuer` e `protected_resources` nei metadati | §3, §3.2 | `src/agent/discovery.ts` | e2e S1 |
| PA: User ID per Company, delega per User ID, `sid` casuale, Session JWT per richiesta | §5.1, §5.2 | `src/agent/identity.ts`, `src/agent/poppy-client.ts`, `src/agent/signer.ts` | e2e S1/S2, validatore (lato Company) |
| PA: client metadata document e JWKS | §4.1 | `src/agent/identity.ts`, `src/agent/main.ts` | e2e S2 (verificati dal gateway) |
| Contesto interno firmato, scope ricontrollati nei servizi | guide "Internal services" | `src/shared/internal-auth.ts`, `src/services/kit.ts` | `test/internal-auth.test.ts` |
| Direct Sign-In: PKCE S256, PAR, `prompt=consent`, `iss` nel redirect, scambio del codice con assertion | §4.2 | `src/login/provider.ts`, `src/login/interactions.ts`, `src/agent/oauth.ts` | e2e S4 |
| Consenso: mai più scope del richiesto, almeno uno, nome e dominio del PA, avviso | §4.7, §10.8 | `src/login/interactions.ts` | e2e S4, S9 |
| `scope` obbligatorio, scope sconosciuti → `invalid_scope` | §4.7 | `src/login/main.ts` | Controllo manuale (curl su PAR) |
| Refresh token da ogni accesso, rotazione, `scope` ridotto, `resource` per MCP | §4.4, §4.5 | `src/login/provider.ts`, `src/agent/oauth.ts` | e2e S4, S8(d) |
| Nuovo accesso con tutti gli scope ancora necessari, revoca del refresh token sostituito | §4.7, §4.6 | `src/agent/scenarios/s4-consent.ts`, `src/login/provider.ts` | e2e S4 |
| Disconnessione dall'account dell'utente → `invalid_token` | §5.5 | `src/login/main.ts` (App collegate), `src/gateway/tokens.ts` | e2e S8(a) |
| 401 senza codice d'errore con `scope`, 403 `insufficient_scope` | §7 | `src/gateway/scopes.ts`, `src/gateway/routes/account.ts` | e2e S3, S4, S8(d) |
| Token MCP solo con `resource` = `url`, token generico rifiutato con `resource_metadata` | §4.5, §7 | `src/gateway/routes/mcp.ts` | e2e S4, validatore (`mcp.invalid-token`) |
| Conversazioni: POST, messages, events, handoff, cancel, close; ID richiesta per utente, `request_id_conflict`; `wait` e `cursor` | §8.2, §8.3, §8.5 | `src/gateway/routes/conversations.ts`, `src/gateway/conversations/store.ts` | Validatore (`conversations.*`), e2e S5, S6 |
| Proprietà della conversazione (PA, User ID, account) → `conversation_not_found` | §8.2 | `src/gateway/routes/conversations.ts` | Validatore |
| Stato `working`/`handoff`/`responder`/`closed`, eventi `state`, `author.type` | §8.7, §8.8 | `src/gateway/conversations/store.ts`, `src/gateway/routes/conversations.ts` | e2e S6 |
| Passaggio a persona e annullamento | §8.9 | `src/gateway/routes/conversations.ts`, `src/services/contact-center.ts` | e2e S6 |
| Direct Conversation: genitore aperto, proprietario, un solo figlio aperto, `direct_opened`/`direct_closed`, accettazione `user_requested` | §8.10 | `src/gateway/routes/conversations.ts` | Validatore (parti senza login) |
| Evento `authorization` per accesso mancante, la conversazione continua dopo il login | §8.11 | `src/gateway/conversations/agent.ts` | e2e S3 |
| Errori di conversazione (`conversation_closed`, `invalid_cursor`, `invalid_request`…) | §8.13 | `src/gateway/routes/conversations.ts` | Validatore |
| Join del browser: pagina con codice e cookie `__Host-`, `authorize` con Session header e `poppy:browser-sign-in`, invio del modulo, cookie di Session | §6 | `src/gateway/routes/web.ts`, `src/agent/scenarios/s7-web.ts` | Validatore (`web.*`), e2e S7 |
| Sito con gli scope del cookie, errore che nomina lo scope | §6 | `src/gateway/routes/web.ts` | e2e S7 |
| Blocco di un `client_id` → `invalid_session` alle risorse, `invalid_client` al login | §4.1 | `src/login/main.ts`, `src/login/provider.ts`, `src/gateway/main.ts` | e2e S8(e) |
| Riuso del JWT, `htm`/`htu`/`aud`/`iat` sbagliati | §5.3 | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, e2e S8(b)(c) |
| User ID per Company, stesso su domini con lo stesso issuer, diverso tra PA | §5.1, §3.2 | `src/agent/identity.ts` | e2e S9 |
| Idempotenza delle scritture API (`Idempotency-Key`) | §11 (draft) | `src/gateway/idempotency.ts`, `src/gateway/orchestrator.ts`, `src/services/util.ts` | e2e S5, `test/services/services.test.ts` |
| Cookie del sito che non sopravvive alla Session | §6 | `src/gateway/routes/web.ts`, `src/gateway/session-store.ts` | e2e S7 |
| Pagine del sito senza browser: Session header verificato, mai con access token | §5.2 | `src/gateway/routes/discovery.ts` | Validatore |
| `Cache-Control: no-store` sulle risposte con accesso all'account | guide "Transport" | `src/gateway/app.ts` | e2e S4 (ispezione header) |
