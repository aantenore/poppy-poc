# Requirements → code and tests map

Poppy 1.0 spec sections. The PoC exposes the OpenAPI API and an MCP server with only catalog search without an account (D68): the other interfaces were removed from the demo (D63) and their rows do not appear. "Validator" = kit check (`make validate`), id in parentheses.

| Requirement | Section | Code | Test |
| --- | --- | --- | --- |
| `poppy.json` at the well-known path, `organization.domain` = serving host, fields | §3, §3.1 | `src/gateway/documents.ts` | Validator (`discovery.*`) |
| Protected resource metadata with exact `resource` and issuer | §3.2 | `src/gateway/documents.ts` | Validator (`metadata.*`) |
| RFC 8414 metadata, `protected_resources` with all domains, `revocation_endpoint`, `refresh_token` | §3.2 | `src/login/provider.ts`, `src/login/main.ts` | Validator (`metadata.*`) |
| Same issuer and same scopes across domains | §3.2 | `config/aurora.json` | Validator (`metadata.same-issuer`, `metadata.same-auth`) |
| Described scopes, `scope_hints` with both fields | §4.7 | `config/aurora.json`, `src/gateway/documents.ts` | Validator (`metadata.scopes-described`) |
| `client_id` = client metadata document URL, fetch without redirects, `jwks_uri`/`redirect_uris` on the same domain | §4.1, §5.3 | `src/shared/client-metadata.ts`, `src/shared/safe-fetch.ts`, `src/login/provider.ts` | Validator (`session.*`, `assertion.*`) |
| ES256/PS384 assertion, `aud` = issuer string, ≤ 5 min, `jti` not reused | §4.1 | `src/login/provider.ts` | Validator (`assertion.*`) |
| Private addresses only if configured | §3 | `src/shared/safe-fetch.ts`, `src/login/provider.ts` | — |
| Session JWT: `typ`, ES256, delegation in `poppy_dlg`, `kid` thumbprint, claims, `htm`/`htu`, `iat`, `ath` | §5.2, §5.3 | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validator (`session.*`) |
| Delegations: ES256/PS384, `typ`, `iss`, expiry, ≤ 24 h, cache by hash | §5.2 Delegated keys | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validator |
| `jti` replay rejected | §5.3 | `src/shared/session-verify.ts` (`JtiCache`) | `test/session-verify.test.ts` |
| `Poppy-Version` → `version_unsupported` | §3.4 | `src/shared/session-verify.ts` | `test/session-verify.test.ts`, validator (`session.version-*`) |
| Session by `client_id`+`sid`+User ID, `session_ended`, `sid` with another User ID rejected | §5.3, §5.5 | `src/gateway/session-store.ts` | `test/session-store.test.ts` |
| Token: 401 `invalid_token` in `WWW-Authenticate`, token's `client_id` = `iss`, never from URL | §5.3, §5.6, §7 | `src/gateway/app.ts`, `src/gateway/tokens.ts` | Validator (`token.*`) |
| 429 with `Retry-After` | §5.6 | `src/shared/rate-limit.ts`, `src/gateway/app.ts` | — |
| Secrets kept out of logs | §10.2 | `src/shared/log.ts` | Manual log check (M1) |
| `apis` with OpenAPI 3.1 and MCP, `web: {}` without `browser_session_endpoint` | §3.1, §6, §7 | `src/gateway/documents.ts`, `src/gateway/routes/api.ts` | Validator (`openapi.*`), `test/gateway/mcp.test.ts`, `test/e2e/chat.test.ts` |
| Stateless Streamable HTTP MCP server, same functions as OpenAPI, Session header verified, calls without account | §7 | `src/gateway/routes/mcp.ts`, `src/gateway/routes/api.ts` | `test/gateway/mcp.test.ts`, validator (`mcp.no-token`) |
| MCP: resource metadata with `resource` = `url` and issuer in `authorization_servers`; only tokens issued for its `url`, `invalid_token` with `resource_metadata` | §4.5, §7 | `src/gateway/documents.ts`, `src/gateway/routes/mcp.ts`, `src/gateway/app.ts` | `test/gateway/mcp.test.ts`, validator (`mcp.metadata`, `mcp.authorization-servers`, `mcp.invalid-token`) |
| PA: MCP client with Session header on every message, without a token (the group token is not valid at the MCP server) | §5.2, §7 | `src/agent/poppy-client.ts`, `src/agent/chat/poppy-runtime.ts` | `test/chat/poppy-runtime.test.ts` |
| APIs accept Session header, no cookie, token errors in `WWW-Authenticate` | §5.6, §7 | `src/gateway/app.ts`, `src/gateway/routes/api.ts` | Validator, `test/e2e/chat.test.ts` |
| PA: discovery with HTTPS redirects, exact path, `organization.domain`, issuer from PRM, `issuer` and `protected_resources` in metadata | §3, §3.2 | `src/agent/discovery.ts` | `test/e2e/chat.test.ts` |
| PA: User ID per Company, delegation per User ID, random `sid`, Session JWT per request | §5.1, §5.2 | `src/agent/identity.ts`, `src/agent/poppy-client.ts`, `src/agent/signer.ts` | `test/e2e/chat.test.ts`, validator (Company side) |
| PA: client metadata document and JWKS | §4.1 | `src/agent/identity.ts`, `src/agent/main.ts` | `test/e2e/chat.test.ts` (verified by the gateway) |
| Signed internal context, scopes re-checked in services | "Internal services" guide | `src/shared/internal-auth.ts`, `src/services/kit.ts` | `test/internal-auth.test.ts` |
| Direct Sign-In: PKCE S256, PAR, `prompt=consent`, `iss` in the redirect, code exchange with assertion | §4.2 | `src/login/provider.ts`, `src/login/interactions.ts`, `src/agent/oauth.ts` | `test/e2e/chat.test.ts` |
| Consent: never more scopes than requested, at least one, PA name and domain, warning | §4.7, §10.8 | `src/login/interactions.ts` | `test/e2e/chat.test.ts` |
| `scope` required, unknown scopes → `invalid_scope` | §4.7 | `src/login/main.ts` | Manual check (curl on PAR) |
| Refresh token from every sign-in, rotation, reduced `scope`, `resource` | §4.4, §4.5 | `src/login/provider.ts`, `src/agent/oauth.ts` | — |
| New sign-in with all scopes still needed, revocation of the replaced refresh token | §4.7, §4.6 | `src/agent/oauth.ts`, `src/login/provider.ts` | `test/e2e/chat.test.ts` |
| 401 without error code with `scope`, 403 `insufficient_scope` | §7 | `src/gateway/scopes.ts`, `src/gateway/routes/account.ts` | `test/e2e/chat.test.ts` |
| JWT reuse, wrong `htm`/`htu`/`aud`/`iat` | §5.3 | `src/shared/session-verify.ts` | `test/session-verify.test.ts` |
| User ID per Company, different across PAs | §5.1 | `src/agent/identity.ts` | — |
| Idempotency of API writes (`Idempotency-Key`) | §11 (draft) | `src/gateway/idempotency.ts`, `src/gateway/orchestrator.ts`, `src/services/util.ts` | `test/e2e/chat.test.ts` (return), `test/services/services.test.ts` |
| Site pages without a browser: Session header verified, never with an access token | §5.2 | `src/gateway/routes/discovery.ts` | Validator |
| `Cache-Control: no-store` on responses with account access | "Transport" guide | `src/gateway/app.ts` | — |
