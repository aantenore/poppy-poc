# Poppy survey: Aurora Retail Group

Date: 2026-11-23.

## Live today

Nessun sistema esistente: la Company è simulata e costruita da zero nel PoC. `survey` del validatore verrà eseguito in M1 contro l'ambiente locale.

## Domains

| Domain | Redirects to | Serves customers | Notes |
| --- | --- | --- | --- |
| aurora-outdoor.localhost | — | sì (finto) | Brand outdoor |
| aurora-home.localhost | — | sì (finto) | Brand casa, stesso issuer |
| login.aurora-group.localhost | — | login | Issuer condiviso |

## OAuth server or identity provider

oidc-provider 9.15 (in-house nel PoC).

| Capability | Supported? | Evidence |
| --- | --- | --- |
| RFC 8414 metadata, can add fields | yes | `discovery` config |
| `private_key_jwt` with keys from `jwks_uri` | yes | `clientAuthMethods`, `enabledJWA` |
| Clients identified by URL, not registered | yes (sperimentale) | `features.clientIdMetadataDocument` |
| Standard OAuth sign-in and refresh grants | yes | core |
| Token hooks | yes | `extraTokenClaims`, `issueRefreshToken`, `assertJwtClientAuthClaimsAndHeader` |
| Access tokens tied to `client_id` at resources | yes | introspection `client_id` |
| DPoP-bound access tokens | yes, non usato | `features.dPoP` |
| Refresh tokens, lifetime, rotation | yes | `ttl`, `rotateRefreshToken` |
| Device authorization grant | yes | `features.deviceFlow` |
| PKCE S256, `iss` in redirects | yes | core, RFC 9207 |
| Revocation (RFC 7009) | yes | `features.revocation` |
| Resource indicators (RFC 8707) | yes | `features.resourceIndicators` |
| Access token format and validation | opaco + introspezione | `features.introspection` |

## Test identity hosting

`https://pa-validator.localhost`, file statici serviti da Caddy da `.poppy/` (solo `agent.json`, `jwks.json`).
