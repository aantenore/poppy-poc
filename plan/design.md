# Poppy design: Aurora Retail Group

Status: approved by Antonio on 2026-11-23

```json poppy-design
{
    "domain": "aurora-outdoor.localhost",
    "milestones": ["foundation", "interfaces", "sign-in"],
    "interfaces": ["openapi", "mcp", "conversations", "web"],
    "sign_in": ["direct"],
    "extensions": []
}
```

Secondo dominio con lo stesso design e lo stesso issuer: `aurora-home.localhost` (validato passando l'URL esplicito).

## 1. Scope

| Decision | Recommendation and why | Engineer's decision |
| --- | --- | --- |
| Interfaces | openapi, mcp, conversations, web: servono gli scenari S1–S9 | approvato |
| Sign-in types | Direct (authorization code + PKCE, PAR disponibile, `prompt=consent`). Device opzionale: oidc-provider lo offre, attivabile da config, non negli scenari | approvato |
| Scopes and descriptions | `orders:read`, `returns:create`, `addresses:write`, `loyalty:read`, `poppy:browser-sign-in`; descrizioni in `auth.scopes` e nell'OpenAPI, `scope_hints` per tutti tranne `poppy:browser-sign-in` | approvato |
| Scopes per sign-in type | Tutti con Direct | approvato |
| Which Personal Agents | Qualsiasi PA con CIMD valido; blocklist admin per `client_id` (S8e) | approvato |
| Rate limits | 429 + `Retry-After` per `client_id` al gateway, soglie in config | approvato |
| Access tokens (DPoP?) | Bearer opachi, introspezione; DPoP fuori ambito | approvato |
| Session JWT window | `iat` ±60 s, replay `jti` rifiutato | approvato |
| Access token lifetime | 10 min | approvato |
| Refresh token lifetime | 14 giorni, rotazione attiva | approvato |
| Extensions | Nessuna | approvato |

Fuori ambito: Operations, Mediated Sign-In, DPoP, Web Bot Auth.

## 2. Architecture

| Component | Pattern (from patterns/) | Why | Existing system it builds on |
| --- | --- | --- | --- |
| poppy.json and protected resource metadata | poppy-json (servito dal gateway da config) | Un documento per dominio, generato da config | Nessuno (greenfield) |
| OAuth server and token endpoint | token-endpoint | oidc-provider con CIMD | oidc-provider |
| Verifying Personal Agents | session-header (fetch CIMD senza redirect, cache) | Riuso tra gateway e login | jose |
| Session header verification | session-header, nel gateway | Unico punto esposto | jose |
| Session JWT replay cache | Per gateway, in memoria | Una istanza per brand | — |
| Session records | session-records, nel gateway | Chiave `client_id`+`sid`+User ID | In memoria |
| APIs (OpenAPI) | openapi | Gateway → servizi interni | Servizi finti |
| MCP | mcp (Streamable HTTP, PRM propria) | Stesso dato dell'OpenAPI | @modelcontextprotocol/sdk |
| Conversations | conversations | Company Agent a regole + contact-center | Servizi finti |
| Web browsing | web-browsing | Join con codice + cookie `__Host-` | Pagine del gateway |
| Sign-in and consent pages | sign-in | Login + consenso italiano, nome PA e dominio `client_id` | oidc-provider interactions |
| Scope enforcement | Gateway + ricontrollo nei servizi | Zero trust | — |
| Account settings | Pagina "app collegate" sul login: revoca grant per PA | S8a | oidc-provider grants |

```mermaid
flowchart LR
  PA[Demo Agent / Agente B] --> EDGE[Caddy TLS]
  EDGE --> GWO[Gateway outdoor]
  EDGE --> GWH[Gateway home]
  EDGE --> LOGIN[Login oidc-provider]
  GWO & GWH --> SVC[catalog inventory orders returns payments loyalty shipping contact-center]
  GWO & GWH & SVC & LOGIN --> AUDIT[audit + SSE]
  AUDIT --> PANEL[Pannello]
```

Tutti i componenti sono nuovi (PoC).

## 3. Mapping

### Scopes

| Scope | Description | Existing permissions it grants | Mediated Sign-In |
| --- | --- | --- | --- |
| `orders:read` | Vedere ordini e resi | orders.read, returns.read | n/a |
| `returns:create` | Aprire resi e cambi, con rimborso | returns.create, payments.refund, shipping.label | n/a |
| `addresses:write` | Vedere e modificare indirizzi salvati | addresses.* | n/a |
| `loyalty:read` | Vedere punti fedeltà | loyalty.read | n/a |
| `poppy:browser-sign-in` | Usare il sito con l'accesso approvato (sito con scope) | sessione web | n/a |

### Sessions and tokens

| Record | Fields | Stored in | Maps to existing |
| --- | --- | --- | --- |
| Session | `client_id`, `sid`, User ID, Agent ID, account usato, ended | Gateway (memoria) | — |
| Refresh token | `client_id`, account, scope, scadenza | oidc-provider | Grant |
| Access token | `client_id`, account, scope, `resource`, refresh token, scadenza | oidc-provider (opaco) | Introspezione |

## 4. Plan

| Milestone | What it delivers | Validator command | Manual checks |
| --- | --- | --- | --- |
| foundation | poppy.json, PRM, metadati login, verifica Session | `node vendor/implement-personal-agent-protocol/validate/index.ts check https://aurora-outdoor.localhost --milestone foundation --allow-private-addresses` | checklist Foundation |
| interfaces | OpenAPI, MCP, conversazioni, tasks/feedback, browser join | `... --milestone interfaces` | handoff, Direct Conversation (vitest) |
| sign-in | Direct Sign-In, refresh, revoca, scope su tutti i canali | `... --milestone sign-in` | checklist Sign-in, test S3/S4/S8 |

Staging domain: aurora-outdoor.localhost (locale, Caddy). Test identity hosted at: https://pa-validator.localhost

## 5. Open questions and risks

Vedi `docs/PLAN.md` § Rischi.
