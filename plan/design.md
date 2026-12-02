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
| Interfaces | openapi: the four demo paths are enough (catalog, cart and checkout, orders, returns). `web: {}` stays without a join endpoint | approved |
| Sign-in types | Direct (authorization code + PKCE, PAR available, `prompt=consent`). Device optional: oidc-provider offers it, can be enabled from config, not used | approved |
| Scopes and descriptions | `orders:read`, `orders:create`, `returns:create`; descriptions in `auth.scopes` and in the OpenAPI, `scope_hints` for all | approved |
| Scopes per sign-in type | All with Direct | approved |
| Which Personal Agents | Any PA with a valid CIMD; `client_id` blocklist from config | approved |
| Rate limits | 429 + `Retry-After` per `client_id` at the gateway, thresholds in config | approved |
| Access tokens (DPoP?) | Opaque Bearer, introspection; DPoP out of scope | approved |
| Session JWT window | `iat` ±60 s, `jti` replay rejected | approved |
| Access token lifetime | 10 min | approved |
| Refresh token lifetime | 14 days, rotation enabled | approved |
| Extensions | None | approved |

Out of scope: Operations, Mediated Sign-In, DPoP, Web Bot Auth.

## 2. Architecture

| Component | Pattern (from patterns/) | Why | Existing system it builds on |
| --- | --- | --- | --- |
| poppy.json and protected resource metadata | poppy-json (served by the gateway from config) | One document per domain, generated from config | None (greenfield) |
| OAuth server and token endpoint | token-endpoint | oidc-provider with CIMD | oidc-provider |
| Verifying Personal Agents | session-header (CIMD fetch without redirects, cache) | Reused across gateway and login | jose |
| Session header verification | session-header, in the gateway | Only exposed point | jose |
| Session JWT replay cache | Per gateway, in memory | One instance per brand | — |
| Session records | session-records, in the gateway | Key `client_id`+`sid`+User ID | In memory |
| APIs (OpenAPI) | openapi | Catalog, cart and checkout, orders, returns: gateway → internal services | Fake services |
| Sign-in and consent pages | sign-in | Login + English consent, PA name and `client_id` domain | oidc-provider interactions |
| Scope enforcement | Gateway + re-check in services | Zero trust | — |

```mermaid
flowchart LR
  PA[Demo Agent] --> EDGE[Caddy TLS]
  EDGE --> GWO[Gateway outdoor]
  EDGE --> LOGIN[Login oidc-provider]
  GWO --> SVC[catalog inventory orders returns payments shipping]
  GWO & SVC & LOGIN --> AUDIT[audit + SSE]
  AUDIT --> PANEL[Panel]
```

All components are new (PoC).

## 3. Mapping

### Scopes

| Scope | Description | Existing permissions it grants | Mediated Sign-In |
| --- | --- | --- | --- |
| `orders:read` | View orders and returns | orders.read, returns.read | n/a |
| `orders:create` | Make purchases: turn the cart into an order | orders.create, payments.charge | n/a |
| `returns:create` | Open returns and exchanges, with refund | returns.create, payments.refund, inventory.restock, shipping.label | n/a |

### Sessions and tokens

| Record | Fields | Stored in | Maps to existing |
| --- | --- | --- | --- |
| Session | `client_id`, `sid`, User ID, Agent ID, account used, ended | Gateway (memory) | — |
| Refresh token | `client_id`, account, scope, expiry | oidc-provider | Grant |
| Access token | `client_id`, account, scope, `resource`, refresh token, expiry | oidc-provider (opaque) | Introspection |

## 4. Plan

| Milestone | What it delivers | Validator command | Manual checks |
| --- | --- | --- | --- |
| foundation | poppy.json, PRM, login metadata, Session verification | `node vendor/implement-personal-agent-protocol/validate/index.ts check https://aurora-outdoor.localhost --milestone foundation --allow-private-addresses` | checklist Foundation |
| interfaces | OpenAPI: catalog, cart, checkout, orders, returns | `... --milestone interfaces` | chat paths (vitest) |
| sign-in | Direct Sign-In, refresh, revocation, scopes on the API | `... --milestone sign-in` | Sign-in checklist, path tests (incremental consent) |

Staging domain: aurora-outdoor.localhost (local, Caddy). Test identity hosted at: https://pa-validator.localhost

## 5. Open questions and risks

See `docs/PLAN.md` § Risks.
