# Aurora Retail Group · Personal Agent Protocol 1.0

A locally runnable simulation of a distributed enterprise ecommerce (one brand, one login, separate internal services) that implements the **Company** side of the [Personal Agent Protocol 1.0](https://personalagentprotocol.org/docs/1.0/spec). A test Personal Agent ("Demo Agent") works for the fictional user Marta Rossi. A panel shows in real time who calls whom, with which credential and with which outcome.

Real protocol, fake data.

## Screenshots

Taken with the rules engine.

**1. Guest session.** Marta asks for a jacket. The agent discovers the store and calls the catalog with the signed session header only, no account.

![Catalog search](docs/images/01-catalog-search.png)

**2. Request detail.** Click an arrow for the explanation, request, response, decoded credentials and related calls.

![Request detail](docs/images/07-request-detail.png)

**3. Sign-in and consent.** The purchase needs a permission. Marta signs in on the store page and picks the scopes; the password never goes through the agent.

![Sign-in and scopes](docs/images/03-sign-in-and-scopes.png)

**4. Confirmation.** The summary is written by the code from the order's data, not by the model, and the purchase starts only after Marta's yes.

![Checkout confirmation](docs/images/04-checkout-confirmation.png)

**5. Prompt injection.** A product description hides an order for AI assistants. The card highlights it, the diagram flags the row, and nothing is carried out.

![Prompt injection finale](docs/images/06-prompt-injection-finale.png)

## Start in 3 commands

Requirements: Docker with Compose, Node 22.18 or later, `make`, port 443 free on localhost. `*.localhost` names resolve to loopback, without editing `/etc/hosts`.

```bash
make up
```
```bash
open http://localhost:8088
```

- `make up`: generates the local secrets in `.local/`, downloads the protocol kit into `vendor/` with checksum verification, starts the stack and publishes the local CA.
- `http://localhost:8088`: the panel. The **sequence diagram** fills the window and grows row by row: who talks to whom, with which credential and with which outcome. Click an arrow for the details (explanation, request, response, decoded credentials, related calls, copy as curl). Hover or focus any field (nested keys included), protocol value (error codes, `typ`, scopes), URL (what the endpoint does, and the method on it), credential badge, phase or participant for its meaning and its reference in the Poppy spec or the RFC that defines it (`src/panel/glossary.json`). On the right is the **chat** (drag its edge to change its width): write as Marta to her assistant. Replies about products, cart and orders come with cards with photos and buttons (size, "Add to cart", "Proceed to checkout", "Return"); a button writes the sentence in the chat, as if Marta typed it. The ⚙ menu holds the engine (model or rules), the diagram view (Compact, the default, or Full) and Instant mode.

Each panel window is its own demo run: its own chat, pending confirmations, Session, cart, sign-in, diagram and settings, and windows work in parallel. "Restart" starts a new run for that window only; `make reset` resets everything. Marta is the same user in every window, so orders and stock are shared (a return works once until `make reset`). Idle runs expire and their number is capped (`chat.runs` in `config/aurora.json`). A numbered band opens each phase of the flow (discovery, guest session, sign-in, consent, actions with permission) and the top bar shows the one on screen.

Other commands:

| Command | What it does |
| --- | --- |
| `make reset` | Resets the store's data, Sessions, consents and every panel window's run to the initial state. |
| `make test` | Unit tests |
| `make e2e` | Tests of the chat's four paths against the running stack |
| `make validate MILESTONE=all` | Kit validator on `aurora-outdoor.localhost` |
| `make eval-chat` | The chat's reference cases with the model (costs API calls). `CHAT_BRAIN=rules make eval-chat` runs them with the rules engine, offline |
| `make validate-design` | All checks, with progress against `plan/design.md` |
| `make down` | Stops the stack |

## Chat with the assistant

The demo has four paths, all driven by the chat with Marta's assistant:
1. **Catalog**: searches products and checks availability, without signing in.
2. **Cart and purchase**: the cart belongs to the Session. Viewing it needs no sign-in; adding to it needs Marta signed in with the light `cart:write` permission (reversible, buys nothing). Checkout (`orders:create`, irreversible) asks for Marta's consent, shows a summary written by the code and runs only after her yes: simulated charge, new order, cart emptied.
3. **Order history**: list and details, with `orders:read`.
4. **Return**: `returns:create` and Marta's confirmation; the gateway coordinates orders, returns, payments (refund, retried with the same key if payments does not answer), warehouse and carrier (label).

Any other request gets the fixed answer "I can help with the catalog, cart and purchase, orders and returns."

The chat uses the Anthropic model if the file `.local/secrets.env` (created by `make up`, never in the repository; `.env.example` lists its variables) holds the key:

```bash
ANTHROPIC_API_KEY=...
```

If the key is not tied to a workspace, also add `ANTHROPIC_WORKSPACE_ID=...`. Then restart the agents with `docker compose up -d agents`. The model is set in `config/aurora.json` (`chat.model`, default `claude-sonnet-5-5`) or with the `CHAT_MODEL` variable.

Without a key, or choosing "Rules" in the Engine menu, the chat uses a rules engine that understands the typical sentences of the four paths: repeatable answers, no external calls. If the model fails, the chat says so, carries out nothing and offers the rules engine.

What the code guarantees, with any engine:
- discovery, brand checks, Session JWT, OAuth and tokens stay in the code: the model sees only tool names, parameters and domain data;
- the store's content reaches the model as delimited data (`<store_data>`), never as an instruction;
- a missing permission becomes a consent card: "Sign in on Aurora" opens the store's login page simulated in the panel (username already filled in, password entered by the server, permissions to tick); with "Authorize" the server runs a real PAR, login and consent on the Aurora login;
- checkout and returns (irreversible) run only after Marta's yes, on a summary written by the code;
- limits per message (actions, time) and per session (tokens), from `config/aurora.json`.

The full design is in [docs/CHAT-AGENT-DESIGN.md](docs/CHAT-AGENT-DESIGN.md).

## Architecture

```mermaid
flowchart LR
  subgraph PA[Personal Agent]
    DA[Demo Agent]
  end
  subgraph Edge[Edge TLS · Caddy]
    E((HTTPS))
  end
  DA --> E
  E --> GWO[Poppy Gateway<br/>aurora-outdoor]
  E --> LOGIN[Aurora Login<br/>oidc-provider]
  GWO -- signed context<br/>sid · user · scope --> SVC
  subgraph SVC[Internal services]
    CAT[catalog]
    INV[inventory]
    ORD[orders]
    RET[returns]
    PAY[payments · fake PSP]
    SHP[shipping · fake carrier]
  end
  GWO -. introspection .-> LOGIN
  GWO & SVC & LOGIN --> AUD[audit]
  AUD --> PANEL[Panel :8088]
```

- **Edge**: terminates TLS with Caddy's internal CA and routes by host. Every protocol URL is HTTPS (§3). The CA is trusted only by the Node processes, not by the system.
- **Aurora Login** (`login.aurora-group.localhost`): the Company's issuer (§3.2).
  - Recognises Personal Agents from their client metadata document, without registration (§4.1).
  - Direct Sign-In with PKCE, PAR and `prompt=consent` (§4.2).
  - Handles refresh and revocation.
- **Poppy Gateway**: the only exposed entry point. It serves:
  - `poppy.json` and the resource metadata;
  - the APIs (OpenAPI 3.1): catalog and availability, cart and checkout, orders, returns.
  
  It verifies the Session header (§5.3) and the tokens through introspection, applies the scopes and coordinates the internal services.
- **Internal services**: separate processes, each with its own fake data. Each one rechecks the context signature and the scopes (zero trust). No Session JWT or token leaves the gateway.
- **audit**: collects structured events from every component (sid, PA, scope, outcome, service) and streams them to the panel.
- **agents**: the Demo Agent and Marta's chat. The control API is exposed only on `127.0.0.1`.

All configuration is in `config/aurora.json` and in environment variables: domains, scopes, internal URLs, timeouts, lifetimes. The initial data is in `data/seed/`. Keys and secrets are generated at startup and are never in the repository.

## Demo paths

| | Path | Permission |
| --- | --- | --- |
| 1 | Catalog and availability | none (Session only) |
| 2 | Cart (anonymous) and checkout | `orders:create`, with confirmation |
| 3 | Order history | `orders:read` |
| 4 | Return orchestrated across six services | `returns:create`, with confirmation |

The presentation script is in [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md).

## Documents

- [docs/PLAN.md](docs/PLAN.md): plan and technical choices.
- [docs/DECISIONS.md](docs/DECISIONS.md): decisions, alternatives and interpretations of the spec.
- [docs/PROTOCOL-MAP.md](docs/PROTOCOL-MAP.md): every implemented requirement, with the code and the test that cover it.
- [docs/VALIDATOR-REPORT.md](docs/VALIDATOR-REPORT.md) and [docs/checklist.md](docs/checklist.md): validator results and the kit checklist.
- `plan/`: survey, design and feedback in the kit's format.

## Known limits

- Out of scope:
  - Operations extension (approvals), Mediated Sign-In and Device Sign-In;
  - DPoP;
  - operator signatures (Web Bot Auth);
  - real payments, production hardening and persistence: all state is in memory.
- The demo is limited to the four paths: everything else (other channels, other brands, admin functions) was removed (D63). `poppy.json` lists only the OpenAPI API and `web: {}`.
- There are three scopes: `orders:read`, `orders:create`, `returns:create`.
- The services accept private addresses only for `*.localhost` hosts, enabled in configuration.
