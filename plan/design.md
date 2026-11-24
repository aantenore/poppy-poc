# Poppy design: Aurora Retail Group

Status: approved by Antonio on 2026-11-23

```json poppy-design
{
    "domain": "aurora-outdoor.localhost",
    "milestones": ["foundation", "interfaces", "sign-in"],
    "interfaces": ["openapi"],
    "sign_in": ["direct"],
    "extensions": []
}
```

## 1. Scope

| Decision | Recommendation and why | Engineer's decision |
| --- | --- | --- |
| Interfaces | openapi: bastano i quattro percorsi della demo (catalogo, carrello e checkout, ordini, resi). `web: {}` resta senza endpoint di join | approvato |
| Sign-in types | Direct (authorization code + PKCE, PAR disponibile, `prompt=consent`). Device opzionale: oidc-provider lo offre, attivabile da config, non usato | approvato |
| Scopes and descriptions | `orders:read`, `orders:create`, `returns:create`; descrizioni in `auth.scopes` e nell'OpenAPI, `scope_hints` per tutti | approvato |
| Scopes per sign-in type | Tutti con Direct | approvato |
| Which Personal Agents | Qualsiasi PA con CIMD valido; blocklist per `client_id` da config | approvato |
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
| APIs (OpenAPI) | openapi | Catalogo, carrello e checkout, ordini, resi: gateway → servizi interni | Servizi finti |
| Sign-in and consent pages | sign-in | Login + consenso italiano, nome PA e dominio `client_id` | oidc-provider interactions |
| Scope enforcement | Gateway + ricontrollo nei servizi | Zero trust | — |

```mermaid
flowchart LR
  PA[Demo Agent] --> EDGE[Caddy TLS]
  EDGE --> GWO[Gateway outdoor]
  EDGE --> LOGIN[Login oidc-provider]
  GWO --> SVC[catalog inventory orders returns payments shipping]
  GWO & SVC & LOGIN --> AUDIT[audit + SSE]
  AUDIT --> PANEL[Pannello]
```

Tutti i componenti sono nuovi (PoC).

## 3. Mapping

### Scopes

| Scope | Description | Existing permissions it grants | Mediated Sign-In |
| --- | --- | --- | --- |
| `orders:read` | Vedere ordini e resi | orders.read, returns.read | n/a |
| `orders:create` | Fare acquisti: trasformare il carrello in un ordine | orders.create, payments.charge | n/a |
| `returns:create` | Aprire resi e cambi, con rimborso | returns.create, payments.refund, inventory.restock, shipping.label | n/a |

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
| interfaces | OpenAPI: catalogo, carrello, checkout, ordini, resi | `... --milestone interfaces` | percorsi della chat (vitest) |
| sign-in | Direct Sign-In, refresh, revoca, scope sull'API | `... --milestone sign-in` | checklist Sign-in, test dei percorsi (consenso incrementale) |

Staging domain: aurora-outdoor.localhost (locale, Caddy). Test identity hosted at: https://pa-validator.localhost

## 5. Open questions and risks

Vedi `docs/PLAN.md` § Rischi.
