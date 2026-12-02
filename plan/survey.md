# Poppy survey: Aurora Retail Group

Date: 2026-11-23.

## Live today

No existing system: the Company is simulated and built from scratch in the PoC. The validator's `survey` will be run in M1 against the local environment.

## Domains

| Domain | Redirects to | Serves customers | Notes |
| --- | --- | --- | --- |
| aurora-outdoor.localhost | — | yes (fake) | Single brand: outdoor |
| login.aurora-group.localhost | — | login | Shared issuer |

## OAuth server or identity provider

oidc-provider 9.15 (in-house in the PoC).

| Capability | Supported? | Evidence |
| --- | --- | --- |
| RFC 8414 metadata, can add fields | yes | `discovery` config |
| `private_key_jwt` with keys from `jwks_uri` | yes | `clientAuthMethods`, `enabledJWA` |
| Clients identified by URL, not registered | yes (experimental) | `features.clientIdMetadataDocument` |
| Standard OAuth sign-in and refresh grants | yes | core |
| Token hooks | yes | `extraTokenClaims`, `issueRefreshToken`, `assertJwtClientAuthClaimsAndHeader` |
| Access tokens tied to `client_id` at resources | yes | introspection `client_id` |
| DPoP-bound access tokens | yes, not used | `features.dPoP` |
| Refresh tokens, lifetime, rotation | yes | `ttl`, `rotateRefreshToken` |
| Device authorization grant | yes | `features.deviceFlow` |
| PKCE S256, `iss` in redirects | yes | core, RFC 9207 |
| Revocation (RFC 7009) | yes | `features.revocation` |
| Resource indicators (RFC 8707) | yes | `features.resourceIndicators` |
| Access token format and validation | opaque + introspection | `features.introspection` |

## Test identity hosting

`https://pa-validator.localhost`, static files served by Caddy from `.poppy/` (only `agent.json`, `jwks.json`).
