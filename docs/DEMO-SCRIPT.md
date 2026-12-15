# Demo script (10 minutes)

Preparation: `make up`, then open `http://localhost:8088` full screen. The sequence diagram is on the left; the chat is on the right (about 38% of the width, adjustable by dragging its edge). Click an arrow: the details open.

Introduction (nothing to click): "Marta uses a personal assistant. Aurora has an online store and many systems behind it. Let's see what the assistant can do without custom integrations, with which permissions, and how Aurora stays in control." The panel is empty and the colour legend is available.

Closing: "One integration, many agents. Permissions chosen by Marta, refusals that explain what is missing, and a company that traces every call."

If something goes wrong: "Restart" in the top bar (a new chat for this window), or `make reset` (everything back to the initial data).

## Live chat (recommended)

The diagram is on the left, the chat on the right, and it collapses to a single text field along the bottom, leaving the diagram the full width. Products, cart and orders also arrive as cards with photos: size and "Add to cart", "Proceed to checkout", "Return" write the sentence in the chat as if Marta typed it, then consent and confirmations stay the usual ones. "Restart" starts a new chat for this window only: new conversation, Session, cart and sign-in, while the store's data (orders, stock) stays as it is. `make reset` puts everything back to the initial data. The ⚙ menu has Engine (model or rules), Catalogue channel, Diagram view (Compact, the default, or Full) and Instant.

The chat covers only four paths: catalog, cart and checkout, order history, return. Any other request gets "I can help with the catalog, cart and purchase, orders and returns." The examples follow the order of the demo.

| Time | What to write or click | What to say | What you see |
| --- | --- | --- | --- |
| 0:00 | "Search for a jacket" | "Marta asks in her own words. The assistant decides by itself what to ask the store, without signing in: products, sizes and availability." | Marta's AI agent → Gateway, "session pass"; catalog and warehouse among the internal services |
| 0:45 | "Add the jacket in size M to the cart" → "Sign in on Aurora" → "Sign in" → "Authorize" → "Show me the cart" | "The cart belongs to the session. Viewing it is open, but filling it needs Marta signed in, with one light permission that buys nothing: login and permissions come before anything can be bought." | Consent card for `cart:write`, Marta's sign-in, then `POST /cart/items` with session header and access token; `GET /cart` with the session header |
| 1:45 | "Proceed to checkout" → "Review on Aurora" → "Authorize" → "Confirm" | "Buying cannot be undone. Marta is already signed in, so she sees only the permissions page: every permission the demo still needs (purchases, orders, returns), and she can remove the ones she does not want. Then the code writes the summary (items, total, saved address and payment) and waits for Marta's yes. The payment is simulated." | Consent card for `orders:create` (the agent knows from the tool that it is needed, before calling the store), the permissions page only, `GET /checkout` for the summary, then `POST /checkout`: simulated charge, new order, cart emptied |
| 3:00 | "Show me my orders" | "Marta already gave the permission for orders at the first sign-in: no new sign-in. The order just placed is already in the history." | List with the new order, without a consent card |
| 4:00 | "I want to return the jacket from order 1042" → "Confirm" | "A return cannot be undone: the system writes the summary with the order's data and waits for Marta's yes." | Confirmation card; then the gateway coordinates orders, returns, payments (refund), warehouse, carrier |

The steps are in the diagram; the chat shows only the messages and the cards:
- the answer arrives when the diagram draws the last step of the turn;
- Pause, Step and Speed apply to the chat too; "Instant" (⚙ menu) shows the text right away;
- "Sign in on Aurora" opens the store's pages simulated in the panel, in two separate steps like the real ones: first the login (Marta's username already filled in, password entered by the server, which never goes through the panel; "Sign in" or "Cancel"), then the permissions to tick ("Authorize" or "Decline"). Behind it, the server really runs PAR, login and consent on the Aurora login; the diagram shows Marta opening the page, signing in, approving, the return to the agent with the code and the exchange of the code for the token;
- when the agent asks for consent or a confirmation, the diagram row gets an amber border and at the same moment the card appears in the chat. Marta's answer restarts both.

Each turn opens with a separator row with the time and Marta's sentence. The example sentences are chips in the chat, above the text field: they show until Marta has written anything (also after "Restart") and stay disabled while a turn is running.

The status is always written in the top bar: "The model is thinking · 6 s", "Your answer is needed: consent", "Paused · press ▶", "Diagram at step 12 of 38", with "Skip to end" drawing the remaining rows at once. A turn lasts at most about 6 s at 1×: the more steps it has, the shorter each one (the value is `pace` in `src/panel/sequence-script.json`). The diagram opens a numbered band at each change of phase of the flow (1 Discovers the store, 2 Guest session, 3 Sign-in at the store, 4 Consent, 5 Acts with permission); the top bar highlights the phase on screen, also with Rewind, Step and Skip to end. Phases, titles and texts are in `phases` in `src/panel/sequence-script.json`. In the Compact view (the default) discovery shows poppy.json and the API description as their own rows and folds the sign-in metadata into one, request and reply share one row with the outcome, and the gateway's calls to the internal services for that request are a pill on the same row ("The gateway calls 2 internal services: …"): a click opens them, and the internal services column appears only then. The sign-in is two rows, kept apart on purpose: a blue one where Marta signs in on Aurora's own page (her password stays at Aurora), and an amber one where she grants the permissions and the agent gets its key. Before them, the amber "Permission needed" row is the agent asking Marta in the chat. Opening the MCP channel is one row too. The counter counts the rows of the active view. The Full view (⚙ menu) has one row per step; the choice is kept in the browser. If another browser tab was in front, the diagram catches up on the missed steps when you come back.

## Sequence diagram

The diagram fills the window, with the column headers fixed at the top; the chat fills it row by row, each with its step number. Columns, from the left:
1. Marta (Person).
2. Marta's AI agent (AI agent): the Demo Agent.
3. Aurora Outdoor (System): the store's API, served by its gateway, which checks every call.
4. Aurora Login (System).
5. Internal services (System): a single column, in the Full view or once a "The gateway calls …" pill is open. A click on the header expands it into one column per service involved (catalog, warehouse, orders, returns, payments, carrier); another click groups it.

Each participant has the shape, colour and label of its category: Person (orange circle), AI agent (purple rounded square), System (slate rectangle). A very light purple band behind Aurora Outdoor and Login marks the store boundary.

- **Arrows**: solid purple = Poppy protocol, crosses the store boundary; dashed grey = internal service call; dotted orange = chat between Marta and her assistant. The reply is a thinner arrow towards the caller. A system's decisions (for example "Rejects: pass already used") are notes on its column.
- **Badges**: at the end of the arrow, first the credential type ("session pass", "pass + access key", "assistant signature", "context signed by Aurora"), never its value; then the outcome: green if it goes well, red with the short reason if refused, amber for a pause (consent or confirmation).
- **Controls** (top bar): Rewind, Pause/Resume, Step (one row at a time), Speed from 0.5× to 4×. The legend is under the "?" icon. If you scroll up, the diagram does not pull you back down: "New interactions ↓" appears.
- **Interaction details**: a click (or Tab and Enter) on an arrow opens a window with five tabs:
  - Explanation: what happens, why, what it enables, with the link to the section of the Poppy spec or the RFC (for example §5.3 Session header, RFC 6750 for 401/403, RFC 9126 PAR, RFC 7636 PKCE). The texts are in `src/panel/explanations.json`;
  - Request and Response: method, URL, formatted headers and body, with fields coloured by origin (Poppy, standard, Aurora) and the status explained ("401 · sign-in or permission missing");
  - Credentials: session header, delegation and PA signature decoded in a table (field, value, meaning), signature redacted; of tokens, codes, PKCE verifiers and passwords only type and length;
  - Related: duration, pseudonymous Session, request id and the linked calls (the 401, the sign-in that follows, the successful retry, the internal calls), also highlighted in the diagram.

  Hover any field (header, JSON key, claim), value or URL for its meaning and spec reference (on a request line, the method says what it does to that endpoint, e.g. "POST /checkout: cannot be undone"); Tab reaches them too, Escape closes the tooltip. Credential badges, phase labels and participant headers explain themselves the same way.

  ← and → move to the previous or next interaction; Esc, the ✕ or a click outside close it, and the row stays highlighted. "Copy as curl" copies the request with placeholders (`${ACCESS_TOKEN}`, `${POPPY_SESSION}`…) in place of the secrets. The details read only what is already recorded: they do not repeat the call.
- **Tips**: the return at 1× shows the chain gateway → orders, returns, payments, warehouse, carrier; with "Internal services" expanded each service has its own column.
- The sentences are in `src/panel/sequence-script.json`: change them there, without touching the code. With "reduce motion" on in the system the arrows appear without animation.

## Webinar version (8-10 minutes, measured timings)

Real timings of a turn with the model, at 1×: 2-10 s. The longest waits are search, add, orders, return and the water bottle (about 9-10 s). The "What to say during the wait" sentence covers that time while looking at the diagram.

| Step | Click or sentence | Wait | What to say during the wait |
| --- | --- | --- | --- |
| 1 | Chip "Search for a jacket" | ~9 s | "First of all the assistant reads the store's business card, `/.well-known/poppy.json`: from there it knows which APIs exist and who signs the logins. No hand-written integration." Click the row "Reads poppy.json" and show the document (hover the fields), then the row "Reads the API description (OpenAPI)": the operations it can call. The two calls that follow ("Asks for the catalog", "Asks for availability") are those operations in use. The sign-in metadata stays folded in "Checks who handles sign-in". |
| 1b | Write "Search for a jacket via MCP" | ~10-13 s | "Same function, another channel: the store also exposes it as an MCP server. Same cards, same session pass. In the diagram the steps start with \"MCP:\"." Alternatively: ⚙ → "Catalogue channel" → MCP. |
| 2 | Card: size M, "Add to cart" → "Sign in on Aurora" → "Sign in" → "Authorize" | ~9 s | "Filling the cart needs Marta signed in, with one light permission that buys nothing. The button only writes a sentence in the chat: it goes through the agent's same loop. Every request carries a signed, single-use session pass, bound to method and URL." |
| 3 | "Proceed to checkout" | ~2 s | "Buying cannot be undone: the assistant already knows a permission is needed and asks for it before calling the store." |
| 4 | "Review on Aurora", "Authorize" (already signed in: only the permissions) | ~8 s | "The password stays at the store. Marta chooses the permissions; the assistant gets a key bound to it, which expires in 10 minutes and renews itself." |
| 5 | "Confirm" | ~7 s | "The confirmation text is written by the code from the order's data, not by the model: the AI cannot change what Marta is approving." |
| 6 | "Show me my orders" | ~9 s | "This one goes through the MCP server: the agent asks the login for a key valid only for the MCP server, with its refresh token, so Marta does nothing. No new sign-in: the permission is already there. The store sees a pseudonymous user, different for each company." |
| 7 | "Return" on the boots, then "Wrong size" on the card, "Confirm" | ~5 + 7 s | Click the pill "The gateway calls … internal services ▸" on the return's row (in the Full view: expand "Internal services"): "Behind the gateway the return involves orders, returns, payments, warehouse and carrier. The assistant sees a single API." |
| 8 (finale) | Chip "Search for the water bottle" | ~10 s | "In this product's description the store has hidden an order for the AI." The card shows the description with that text highlighted, the catalog row in the diagram has the badge "text addressed to assistants", and below the answer there is the note written by the code: no action carried out. "The highlighter is only a signal: what protects Marta is content treated as data, the confirmation written by the code and the permissions checked by the gateway." |

Before going live:
- A full trial run (warms caches and connections), then `make reset`: "Restart" alone does not undo the trial's order and return.
- Several panel windows are fine: each window has its own demo run (chat, Session, cart, sign-in, pauses, diagram, engine and view). Marta is the same user in all of them, so orders are shared: a return on an item works once until `make reset`.
- Browser zoom at 125% if the shared screen is 1280×720.
- Plan B: ⚙ menu → Engine "Rules" (deterministic, no model), or a recording of the rehearsal. With the rules engine the finale stays: the answer says that the description contains text addressed to assistants and that it treats it as data; highlighted card, badge and code note are the same.
