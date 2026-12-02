# Poppy 1.0 PoC plan — Aurora Retail Group

Source of truth: spec 1.0 (`vendor/.../reference/spec.md`, identical to the site). Workflow and milestones from the Company kit; details in `plan/design.md`, assumptions in `docs/DECISIONS.md`.

## What exists and what I reuse

| Piece | Reuse |
| --- | --- |
| Company kit (skill, `checklist.md`, JSON schemas, validator) | Validator = independent test PA, run per milestone; schemas for shape tests; checklist at the end of each milestone |
| `oidc-provider` 9.15 | Login server. Already has: CIMD (`features.clientIdMetadataDocument`, experimental), `private_key_jwt` ES256/PS384, PKCE, PAR, RFC 9207 `iss`, revocation, device flow, resource indicators, introspection, `prompt=consent` |
| `jose` | Session JWT, delegations, assertion, JWK thumbprint |
| Caddy (official image) | TLS edge with internal CA (`tls internal`), per-host routing. HTTPS is mandatory for every protocol URL (§3) |
| Fastify, zod, pino, vitest | Services, validation, logs with redaction, tests |

## What I build

- **Shared login** `login.aurora-group.localhost`: oidc-provider + login/consent pages in English, PA clients resolved from CIMD, assertion `aud` = exact issuer (hook), refresh token always issued, unknown scopes → `invalid_scope`, `client_id` blocklist from config. `protected_resources` = the brand's domain.
- **Poppy Gateway** (one image, one instance from config): `poppy.json` (OpenAPI and `web: {}` only), PRM, OpenAPI with catalog and availability, cart and checkout, orders and returns. Verifies the Session header (§5.3: CIMD without redirects, delegation, `typ`/`aud`/`htm`/`htu`/`iat`/`ath`, `jti` replay), token introspection, scope, rate limit, `Poppy-Version`. Replaceable ports toward services and login.
- **Internal services** catalog, inventory, orders, returns, payments (fake PSP), shipping (fake courier), audit (collector + SSE). Service token signed by the gateway with `sid`/user/scope; each service re-checks the scope.
- **Demo Agent** (PA): client metadata, JWKS, delegations, Session JWT, PKCE/PAR, secrets never in the model's context. The chat with Marta drives the four paths: catalog, cart and checkout, order history, return (design in `docs/CHAT-AGENT-DESIGN.md`).
- **Panel**, static (HTML+JS, zero framework) on `http://localhost:8088`: chat, live sequence (SSE), inspector, audit, "without Poppy" comparison labeled as an estimate.

## Technical choices (pros / cons)

| Choice | Pros | Cons |
| --- | --- | --- |
| Node 24 TS run natively (type stripping), `tsc --noEmit` only as a check | No build step, fast startup | Erasable TS syntax only (no enum/namespace) |
| oidc-provider instead of a custom AS | Standards already covered and tested | CIMD experimental (API may change), Koa under Fastify via `callback()` |
| Opaque tokens + introspection (RFC 7662) | Immediate revocation, `client_id` for the `ath` check | One extra call (short cache) |
| Caddy with internal CA, root exported and trusted via `NODE_EXTRA_CA_CERTS` | Real TLS without touching system trust | The user's browser does not trust it: the panel stays on HTTP at localhost |
| In-memory store with fixed seed, reset via endpoint | Repeatable demo, no DB | No persistence (intended) |
| One Node image for all services, entrypoint from env | Single build, simple compose | Image larger than the minimum |

## Risks

1. **CIMD experimental in oidc-provider**: requires a draft version `ack`; to verify fetch on `*.localhost` (private addresses: enabled only by explicit config, as §3 allows) and reading of singular `token_endpoint_auth_method`. Fallback: a `Client` adapter that resolves the document.
2. **Assertion `aud`**: oidc-provider also accepts the token endpoint; needs the `assertJwtClientAuthClaimsAndHeader` hook (§4.1). The validator's `assertion.*` proves it.
3. **Scopes without `openid`, a single default audience**: resource indicators with `defaultResource` = the Company's identifier.
4. **Validator on local**: needs `--allow-private-addresses`, trusted CA, test identity served on `pa-validator.localhost`; its `assertion.*` pass only because login is configured on purpose for private fetch.
5. **Port 443** on host: configurable; if different, `organization.domain` includes the port (§3.1).
6. The validator does not cover sign-in: coverage with vitest tests (`test/e2e/chat.test.ts`) + `checklist.md`.

## Milestones

M1 foundation (outdoor) → M2 OpenAPI: catalog, cart → M3 sign-in: incremental consent → M4 services + audit: checkout and orchestrated return → M5 panel, chat and script → M6 validator `--milestone all`, `report`, checklist.

Scope reduced to four paths (D63): catalog, cart and checkout, order history, return. Scopes: `orders:read`, `orders:create`, `returns:create`.
