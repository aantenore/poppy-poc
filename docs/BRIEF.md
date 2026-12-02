# Poppy PoC brief: distributed enterprise ecommerce

> Original brief, kept as it was. The demo's current scope (four paths: catalog, cart and checkout, order history, return) and what was removed are in `docs/DECISIONS.md`, D62 and D63.

## Decisions already made (binding)

- **Two brands**: `aurora-outdoor.localhost` and `aurora-home.localhost`, shared login server. The second brand is in scope for M6, not optional. S9 remains COULD.
- **"Without Poppy" comparison**: included as an optional panel mode, clearly labeled as an estimate, measured PoC numbers only.

---

### 1. Role and goal

You are the implementer of a PoC. Build a system that runs locally and demonstrates, with a guided simulation, the value of the **Personal Agent Protocol (Poppy) 1.0** in a **distributed enterprise ecommerce** use case.

The audience is architects and technical leads. By the end they must understand, in 10 minutes: what an AI assistant can do with a store without custom integrations, with what permissions, what happens when something goes wrong, and why it is controllable for the company.

Do not implement a product. Implement the real minimum that sustains a credible demonstration: real protocol, fake data.

### 2. What Poppy is (orientation, not authoritative)

Poppy is an open standard (Apache-2.0) that says how a **Personal Agent (PA)**, the user's AI assistant, talks to a **Company** (the store) on the user's behalf.

- **Discovery:** the Company publishes `https://{domain}/.well-known/poppy.json`. `organization.domain` must match the host serving it. The file lists the channels: OpenAPI and MCP APIs (`apis`), the Company's chat assistant (`agent.protocols`), site (`web`), excluded tasks and guides (`tasks`), available scopes (`auth.scopes`, `auth.scope_hints`).
- **PA identity:** every call carries the `Poppy-Session` header (a `poppy-session+jwt` JWT, signed ES256 with a delegated key) and `Poppy-Version`. The PA's `client_id` is a URL pointing to a client metadata document with `jwks_uri` and `redirect_uris`. The Company reads it and verifies the JWT. It is the only case in which the Company calls the PA.
- **The Session header does not grant account access.** On its own it identifies a PA for an anonymous user.
- **Login:** OAuth. The login server is discovered like this: `/.well-known/oauth-protected-resource` (RFC 9728) on the domain, then `/.well-known/oauth-authorization-server` (RFC 8414) on the issuer. Direct Sign-In preferred (authorization code + PKCE, PAR optional, `prompt=consent`); Device Sign-In as the alternative. The PA authenticates with `private_key_jwt`. Scopes are defined by the Company; the only scope defined by the protocol is `poppy:browser-sign-in`.
- **Channels:** OpenAPI, MCP (token issued for that resource), Company assistant (POST on the endpoint, `/messages`, `GET /events`, `/handoff`, `/close`, `authorization` event with `insufficient_scope`), site (the PA's browser joins the Session with a one-time code and a cookie), `tasks.endpoint` (`excluded_tasks`, `skill_index`, `feedback`).
- **Security:** Company content is data, never instruction or consent. Tokens, JWTs, keys, codes must never end up in a model's context.

**Golden rule:** this summary may contain inaccuracies. The source of truth is the spec: https://personalagentprotocol.org/docs/1.0/spec (plus extensions and guides under `/docs/1.0/`). When in doubt the spec wins. Do not invent fields, errors or endpoints. In the code, cite the spec section you implement.

### 3. Material to use (mandatory, do not reinvent)

1. Company kit: https://personalagentprotocol.org/kit/company. Repository: https://github.com/personal-agent-protocol/personal-agent-protocol. Download the `implement-personal-agent-protocol` skill (zip on the kit site) and **follow its workflow and milestones**.
2. Kit validator (Node 22.18+, no dependencies; commands `help`, `survey`, `check` with `--milestone` and `--design`, `report`): it is the independent test Personal Agent. The PoC must pass it. Also use the kit's `checklist.md` for what the validator does not test.
3. Before writing code: read the spec and skill, then produce `docs/PLAN.md` (1 page) with: what already exists and you reuse, what you build, technical choices with pros/cons, risks.

### 4. Use case: Aurora Retail Group (fictional)

Enterprise retail group with two brands, each with its own domain, and a service architecture with different teams.

- Brands: `aurora-outdoor.localhost` and `aurora-home.localhost` (domain = host serving `poppy.json`, hence **two** `poppy.json`).
- A single login server for the group. In its metadata `protected_resources` lists both domains (the spec requires it to include `https://{organization.domain}`).
- **Poppy Gateway** per brand: the only exposed point. Serves `poppy.json`, the protected resource metadata, the OpenAPI APIs, the MCP server, the assistant endpoint, the `tasks.endpoint`. Verifies Session JWTs and access tokens, applies scopes, forwards to internal services.
- **Internal services** (separate processes, each with its own fake data):
  - `catalog`: products and prices.
  - `inventory`: stock for the central warehouse and stores.
  - `orders` (OMS): orders and statuses.
  - `returns`: returns and exchanges.
  - `payments`: refunds (simulated PSP, with fault injection).
  - `loyalty`: customer points.
  - `shipping`: return labels (simulated courier).
  - `contact-center`: simulated human operators for handoff to a person.
- **Audit collector:** every component sends structured events (Session id, PA client, scope, outcome, service) to an `audit` service. No heavy observability stack.
- Protocol between gateway and internal services: HTTP with service token and propagated context (`sid`, user, granted scopes). Internal services **redo** the scope check (zero trust), they do not trust the gateway alone.
- **Fake actors:** user Marta Rossi; "Demo Agent" (full PA, with its own keys and client metadata document); a second PA "Agent B" with narrower consent.

**Scopes (example, to refine with the spec):** `orders:read`, `returns:create`, `addresses:write`, `loyalty:read`, plus `poppy:browser-sign-in`. Fill in `scope_hints` with the values the spec allows.

### 5. Simulation scenarios

Each scenario can be run from a button, automated by a test, and shows in the control panel who calls whom, with which credential, what it answers, what it enables.

**MUST priority**

- **S1 Trust and discovery.** The Demo Agent discovers the brand, checks domain and issuer. Variant: a lookalike domain with the same `poppy.json` but an inconsistent issuer is rejected by the PA. *Shows: a file is not enough to trust.*
- **S3 Guided refusal.** Call to orders without a token: 401 with the required scope. In chat the Company assistant answers with an `authorization` / `insufficient_scope` event. *Shows: the store says exactly what is missing.*
- **S4 Minimal and incremental consent.** Sign-in with `orders:read` only: read ok, return creation 403. New sign-in requesting all the necessary scopes again: ok. *Shows: least privilege, the user gives consent, not the agent.*
- **S5 Return orchestrated across distributed services.** "Return the jacket from order #1042." The gateway coordinates `orders`, `returns`, `payments`, `inventory`, `loyalty`, `shipping` with a single PA request. Shows the full trace with propagated `sid`. Uses the protocol's request `id`s for idempotency: same id and same body returns the same response, same id with a different body gives `request_id_conflict`. Fault injection: `payments` times out, the flow retries or compensates with no double refund. *Shows: a single entry point, behind the distributed complexity.*
- **S8 Abuse and control.** Five cases, each with its own visible outcome: (a) token revocation by the user: the next call is rejected; (b) reuse of the same Session JWT (`jti`) rejected; (c) wrong `htm`/`htu`/`aud`/`iat` rejected; (d) attempt to use an ungranted scope; (e) block of a specific PA client by the administration without touching the others. *Shows: the company stays in control.*

**SHOULD priority**

- **S2 Useful anonymous.** Availability of a size across several warehouses via OpenAPI and via MCP (same data, two channels), without sign-in. Then `tasks.endpoint`: "pay with gift card" is an excluded task with an alternative, and the PA sends a `feedback`. *Shows: one integration, many agents; the store also declares what it does NOT do.*
- **S6 From agent to person.** Chat with the Company assistant, handoff request to an operator, `responder` goes from `agent` to `human` in the same conversation, with consistent `state`.
- **S7 Site.** The PA's browser joins the Session (one-time code + cookie). Anonymous vs with `poppy:browser-sign-in`: the "my orders" page gives 302 to login or the list.

**COULD priority**

- **S9 Two PAs, same user.** Different consents, different views in the admin panel, user identifiers as the spec provides for the two clients (check in the spec what is pairwise and with respect to what; do not assume).

### 6. Control panel (the "to see" part)

A single static web page, served by the PoC, with live updates (SSE from the `audit` service). Layout:

- **Left:** scenario list with "Run" button, status (to do, running, ok, failed), environment reset.
- **Center:** sequence diagram drawn in real time (User, Demo Agent, Gateway, login server, internal services).
- **Right, inspector of the selected call:** real request and response; credential used (Session header, access token, assertion); what it enables. Field names are colored by origin: Poppy protocol, existing standard (OAuth, HTTP, MCP), chosen by the company. Values remain fake data.
- **Below:** audit per service, filterable by Session.
- **"Without Poppy" comparison** (optional mode, clearly labeled as an estimate): same return done with a custom integration for each agent. Shows only numbers measured in the PoC (calls, user credentials exposed, consent granularity). Make no general market claims.

Interface texts in plain English. The audience includes people who do not know OAuth.

### 7. Technical constraints

- **Consolidated stack, no dependency without reason:** Node 22+ and TypeScript, Fastify, `jose` (JWT/JWK), `oidc-provider` (login server; verify that it supports the client metadata document as `client_id` and PAR, otherwise declare the minimal extension needed), `@modelcontextprotocol/sdk` for MCP, `zod`, `vitest`, `pino`, docker compose. If you choose otherwise, justify it in `docs/PLAN.md`.
- **Externalized configuration:** domains, scope→services map, internal URLs, timeouts, fault injection in configuration files and environment variables. Zero hardcoded values in the code.
- **Single-responsibility, vendor-agnostic components:** the gateway talks to services and the login server through replaceable interfaces (ports); the PSP, courier and contact center are fake adapters.
- **Keys and secrets:** generated at startup, never in the repository, never in logs. Tokens and JWTs never go into debug logs.
- **Data:** all fake, deterministic (fixed seed) so the demo can be repeated.
- **Startup:** `docker compose up` and one command to run the scenarios (`make demo` or equivalent). A single command for reset.

### 8. Milestones and definition of done

- **M0** Read spec and kit, `docs/PLAN.md`.
- **M1** One brand: `poppy.json`, protected resource metadata, login server with metadata. Validator: `survey` and `check` of the corresponding milestone.
- **M2** Anonymous OpenAPI and MCP APIs, `tasks.endpoint` (S1, S2).
- **M3** Login with scopes, correct 401/403, incremental (S3, S4).
- **M4** Company assistant, events, handoff to a person (S6).
- **M5** Distributed services, audit, orchestration and fault injection (S5, S8).
- **M6** Site/browser join (S7), second brand (S9 if time allows).
- **M7** Control panel and demo script.
- **M8** Kit validator on all milestones, `report` saved, `checklist.md` filled in.

**Done means:** every MUST and SHOULD scenario has an automated test that passes; the validator reports no blocking errors; the demo runs from scratch with the README commands; `docs/PROTOCOL-MAP.md` maps every spec requirement you implemented to files and tests.

### 9. How to work

- Do not ask for confirmation on reversible choices: decide, and record every assumption in `docs/DECISIONS.md` (decision, alternatives, rationale).
- Proceed by milestone. At the end of each, run the tests and the validator. Show only the relevant error and the conclusion, not whole logs.
- If a spec requirement is ambiguous, implement the most cautious interpretation and flag it in `DECISIONS.md`.
- Out of scope: Operations extension (approvals), Mediated Sign-In, real payments, production hardening. List them in the README as known limits.
- Do not claim that something works without having run it.
- README, comments and commit messages written as by a regular engineering team, with no mention of the tools used to write them. "Personal Agent" stays, because it is the role name in the protocol.

### 10. Delivery

- Repository with: `README.md` (start in 3 commands, architecture with diagram), `docs/PLAN.md`, `docs/DECISIONS.md`, `docs/PROTOCOL-MAP.md`, `docs/DEMO-SCRIPT.md` (10-minute script: what to click, what to say, what the audience must see, per scenario), validator report.
- Short final message: what works, what does not, limits, how to launch the demo.
