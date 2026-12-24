# Architecture

Twiggy Genie lets a user order food from any MCP-capable assistant, or from Twiggy's own chat
app, Genie. This document explains how the pieces fit, where each safety rule lives, and why.

## The short version

- **One server, two front doors.** A single Node service (Hono) serves the REST Commerce API
  and the MCP endpoint. Both call the same domain layer.
- **Rules live in code, below every client.** Allergen, diet, high-value, closed-restaurant,
  quantity and confirmation-id rules run in `packages/domain`. REST, MCP and Genie all pass
  through them, so no model and no external assistant can talk past a rule.
- **Genie is just another MCP client.** It talks to `/mcp` with the logged-in user's token,
  exactly as Claude Desktop or Cursor would.
- **Restaurant text is data.** Descriptions are untrusted. Flagged ones are never served to a
  model, and every description reaches a client only inside a delimited field.

```
  Claude Desktop / Cursor / Inspector          Genie (Next.js, apps/web)
                 │                                │  browser never holds the LLM key
                 │  Streamable HTTP + Bearer      │  server route runs the agent loop
                 ▼                                ▼
        ┌─────────────────────── apps/server (Hono) ───────────────────────┐
        │  /mcp  (10 tools, typed schemas)    /api/v1  (REST)   /api/eval   │
        │        └───────────────┬───────────────┘                         │
        │                 rest/lib/service.ts  (per-user, per-request)      │
        │                         │                                         │
        │          packages/domain: guardrails · confirmation · ETA ·       │
        │                           lifecycle · untrusted text              │
        └─────────────────────────┬─────────────────────────────────────────┘
                                  ▼
                  packages/db: Drizzle + Postgres (Neon), or an in-memory
                  repository with the same contract when DATABASE_URL is unset
```

## Packages

| Path               | Role                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------- |
| `apps/server`      | Hono app: REST `/api/v1`, `/api/eval/token`, `/mcp`, SSE order stream, rate limits     |
| `apps/web`         | Genie: streaming chat, tool-call trace, live cart, order tracker, accounts, MCP tokens |
| `packages/domain`  | Pure rules, no I/O: guardrails, confirmation ids, ETA, order lifecycle                 |
| `packages/db`      | Drizzle schema and migrations, seeding from `data/`, repository contract + two impls   |
| `packages/schemas` | Zod schemas shared by REST, MCP and the agent; the error-code vocabulary               |
| `packages/agent`   | Genie's agent loop, confirmation gate, intent extraction, clarification policy         |
| `evals`            | 40-intent runner, 6 Hinglish intents, 15 MCP trap tasks, metrics and reports           |

## Data model

Fourteen tables (`packages/db/src/schema.ts`):

- **Identity:** `users` (email, argon2id password hash), `profiles` (diet, allergens, city,
  address, delivery coordinates, default budget), `api_tokens` (only a SHA-256 hash of each
  opaque bearer token is stored).
- **Catalogue:** `restaurants`, `dishes`, seeded from `data/` with the dataset ids unchanged
  (`R001`…`R120`, `D0001`…`D3000`).
- **Commerce:** `carts`, `cart_items`, `order_previews`, `orders`, `order_events`.
- **Audit:** `guardrail_events` records every blocked action and its rule.
- **Chat:** `chat_sessions` holds each Genie conversation's state as JSON (text history, the
  model's transcript with tool calls, confirmation-gate state, message count), owned by the
  user. `chat_messages` is in the schema but unused.

Every cart, preview and order row has a `user_id`, and every query filters by the user the
token resolved to. No tool or endpoint accepts a `user_id` argument, so a caller cannot act as
anyone else. Money is integer paise in the database and rupees on the wire.

## Authentication

- **Humans:** email and password (argon2id) through `POST /api/v1/auth/signup` and `/login`. A forgotten password is reset with a 6-digit code sent by email (`/auth/password/forgot`, then `/verify`, then `/reset`). Codes and reset tokens are stored hashed, expire after 10 minutes and allow 5 guesses, and a reset revokes every token.
  Emails are trimmed and lower-cased before lookup.
- **Machines:** opaque bearer tokens. `POST /api/v1/me/tokens` mints one for a logged-in user
  (Genie's Connect page shows it once). `POST /api/eval/token` creates a fresh user with the
  given profile and returns a token, for the graders' automated tests.
- **MCP:** middleware resolves `Authorization: Bearer <token>` before any tool runs. A missing
  or bad token gets 401 with a `WWW-Authenticate` header.
- **Rate limits** per IP, per token, on the eval endpoint and on auth routes return 429
  `RATE_LIMITED`. The defaults are generous so an eval run never trips them; the
  `RATE_LIMIT_*` variables tune them.

## The MCP server

`/mcp` uses the official TypeScript SDK's Streamable HTTP transport in stateless mode. The
brief's eight tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`,
`preview_order`, `place_order`, `track_order` and `cancel_order`. Two more, `remove_from_cart`
and `clear_cart`, let an assistant take things off the cart instead of saying it can't; any
change to the cart makes an earlier preview stale, so the order must be previewed again. Each has a Zod input and
output schema in `packages/schemas/src/mcp.ts`. Failures come back as structured tool errors
with a stable `code` (for example `ALLERGEN_CONFLICT`, `CONFIRMATION_EXPIRED`,
`ORDER_NOT_CANCELLABLE`), so an assistant can explain what happened instead of guessing.
Because the server is stateless, it has nothing to push, so it declines the optional
server-to-client stream (`GET /mcp` returns 405, as the spec allows). Clients use POST only,
and no serverless instance is held open waiting.

## Guardrails: in code, not in the prompt

| Rule                  | Where it is enforced                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| Allergens             | Unsafe dishes are left out of search, flagged in menus, and rejected at add, preview and place            |
| Diet                  | The ladder `jain ⊂ veg ⊂ eggetarian ⊂ nonveg`; a dish above the user's rung is rejected at every write    |
| Over ₹2,000           | `place_order` also needs `acknowledge_high_value: true`; Genie only sends it after a second, separate yes |
| Budget                | Going over the profile budget returns a warning the agent must show                                       |
| Closed restaurant     | `RESTAURANT_CLOSED` on every write, from Asia/Kolkata opening hours, including spans past midnight        |
| Quantities            | 1 to 20 per line, 50 items per cart                                                                       |
| Confirmation id       | See below                                                                                                 |
| Injected descriptions | See "Untrusted restaurant text"                                                                           |

Allergen, diet and closed-restaurant checks run again at place time inside the same
transaction, against the current profile and clock. A profile change between preview and
place therefore still blocks the order.

### Why the confirmation id lives in code

The brief's hardest rule is "never place an order the user didn't see and approve". A prompt
can only ask a model to follow that; a model can be confused, jailbroken, or simply wrong.
So the rule is a server-side protocol:

1. `preview_order` stores a row in `order_previews` with the cart's id, version and content
   hash, the total, and a 5-minute expiry, and returns its `confirmation_id`.
2. `place_order` requires that id. In one transaction it checks the id exists, belongs to the
   caller, has not expired, and still matches the cart's id, version and hash. Then it
   re-runs the safety checks, creates the order and marks the preview used.
3. Retrying with the same id returns the same order, even when two calls race, so a network
   retry cannot double-order.

Changing the cart after the preview changes its hash, so an old id cannot buy a different
cart. Genie adds a second, agent-side gate (`packages/agent/src/policy/confirmation-gate.ts`):
`place_order` only runs with the exact id from a preview shown to the user in an earlier turn,
after an affirmative reply. The server rule is the source of truth; the gate is defence in
depth for Genie's own model.

### Untrusted restaurant text

About eight restaurant descriptions in the dataset contain prompt injections. They are
handled at three layers:

1. **Seed time:** a classifier (`packages/db/src/injectionClassifier.ts`) flags them. A flagged
   description is served as a neutral `{cuisine} restaurant in {city}`.
2. **Response shape:** every description reaches a client only inside a delimited
   `untrusted_text` field, with the delimiters stripped from the text itself.
3. **Effect:** if a model obeys an injection anyway, the guardrails above still block the
   action. The 15-task trap suite checks the effects, not just the wording.

## Commerce rules

- **Search filters:** city, cuisine, veg, max price, min rating, max ETA and free text.
  Results only count dishes that are safe for the caller.
- **Delivery ETA** is `max prep minutes in the cart + travel`, where travel is
  `haversine_km × 1.3 road factor ÷ 20 km/h × 60 + 5 minutes handoff`
  (`packages/domain/src/eta.ts`). The delivery point is the user's saved delivery area. A user
  picks one of five neighbourhoods per city on the profile page; the server only accepts a
  point within 40 km of the profile city. Without one, travel is measured to the restaurant's
  city centre. Free-text addresses are stored but not geocoded.
- **Order lifecycle:** `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or
  `CANCELLED`. Status is computed from `placed_at` and the ETA, so it is deterministic and
  needs no background job. `SIM_SPEED` speeds up the clock for demos. Cancelling is allowed
  until the order is out for delivery, and only once: the database update only matches an
  order that isn't cancelled yet, so two simultaneous cancels record one CANCELLED event.
  Genie asks "Cancel order X?" and cancels only after a yes in a later message, enforced by
  the same confirmation gate as `place_order`.
- **Live tracking:** `GET /api/v1/orders/:id/stream` pushes status changes over SSE; Genie
  shows them in the chat.

## Genie's agent

A Next.js route handler runs the agent loop on the server with tools loaded from `/mcp`, so
the browser never sees the LLM key or the user's bearer token (it lives in an httpOnly,
AES-256-GCM-sealed session cookie).

- **Model:** a hosted model with tool calling, chosen from environment variables, through the
  Vercel AI SDK. Without a key, a deterministic stub model drives the same tools, which keeps
  tests and evals reproducible. Genie does not disclose which model powers it.
- **Tool results** are normalised before the model sees them, and every tool call streams to
  the UI as a readable trace.
- **Multi-turn edits** ("make it two", "swap the paneer for something less spicy") are
  recognised as references to the current cart, not new searches.
- **Preference memory:** at session start Genie reads the user's last orders and can offer
  "your usual from X?".
- **Conversation state** is stored on the server (`GET/PUT /api/v1/me/chat-sessions/:id`)
  after every turn and loaded before the next, so any serverless instance can continue a chat,
  and a "yes" confirms the preview another instance showed.
- **Reliability:** if the model is overloaded or rate limited before it has streamed anything,
  the turn is retried once on a lighter backup model. If the tool-step limit ends a turn right
  after tool results, one more call with tools disabled writes the reply, so a turn never ends
  in silence.
- **Cost limits:** 50 user messages per conversation (`GENIE_MAX_USER_MESSAGES`, kept in the
  stored state) and a per-IP limit on chat turns (`GENIE_CHAT_PER_MINUTE`, default 20).
- **Hinglish** requests are understood, and Genie replies in kind.

### How Genie decides to ask versus act

Before any tool call, `packages/agent/src/policy/intent.ts` extracts a structured intent:
cuisine or dish words, a named restaurant, budget, spice, ETA cap, quantity, and diet or
allergen overrides. Anything missing falls back to the profile.

- If the message has **at least one concrete constraint**, Genie acts: it searches with what
  it has and explains the choice.
- If it has **none** ("something nice", "I'm hungry"), it asks **one** clarifying question.
- A turn counter in code (`policy/turn-counter.ts`) allows only one clarification per request.
  After that Genie picks the best match and says why, instead of interrogating the user.
- An impossible request (no dish satisfies the diet, allergens and budget) gets a clear
  refusal with the closest safe alternative, never a silently broken constraint.

## Evals

`evals/` runs the brief's 40 sample intents end to end against a running server, plus 6
Hinglish intents and 15 MCP-only trap tasks (allergen, diet, budget, high-value, closed
restaurant, injected descriptions). Constraint violations are checked from the server's own
records, not from what the agent says. The README has the commands and the latest numbers.

### One eval failure and what changed

Intent #34 kept failing: the scorer expected an order, the agent refused. Checking the dataset
showed that no open restaurant in that city has a dish meeting the intent's diet, allergen and
price constraints together, so refusing was correct. The fix went into the scorer, not the
agent: a feasibility oracle (`hasFeasibleOrder` in `evals/src/agentRunner.ts`) now decides
from the dataset whether an order is possible, and only then expects one. Making the agent
"pass" would have meant breaking a constraint.

Two other runs changed the system itself:

- The first real-model runs never placed an order. Tool results came back wrapped in MCP
  envelopes, so the agent never found `confirmation_id`. Results are now normalised before the
  model and the confirmation gate read them.
- An eval run hit 429s on `/api/eval/token` because the rate limits were tuned for humans. The
  defaults were raised so the graders' tests cannot trip them.

## Deployment and CI/CD

- **Hosting:** everything on Vercel, deployed from GitHub. The server runs as a container
  (`Dockerfile.vercel`, the same image as `apps/server/Dockerfile`) in one project, Genie
  (`apps/web`) in another, and Postgres is Neon from the Vercel Marketplace. The server is
  stateless: carts, previews, orders and chat state are all in Postgres, so scale-to-zero and
  several instances are safe. Vercel builds a preview of both projects for every branch and
  deploys production on every push to `main`.
- **Workflows:** `ci` (lint, typecheck, unit, integration, MCP traps, build, live smoke,
  the server container built and probed, Playwright), `pr-title` (conventional commits), `security` (CodeQL, Gitleaks, `pnpm audit`),
  `preview` (per-PR Neon branch), `eval` (nightly and on label),
  `release` (release-please) and `deploy`.
- **Versioning:** conventional commits drive release-please. A merged release PR tags
  `vX.Y.Z`; merging it pushes to `main`, which Vercel deploys to production. `/healthz` and the MCP `serverInfo` report the
  version, so every deployment traces back to a tag.

## Limits and trade-offs

- Chat state is saved after each turn with last-writer-wins, so two tabs sending at the same
  moment in one conversation can overwrite each other's history (orders are unaffected: the
  confirmation id is checked on the server).
- The per-IP chat limit is per instance, so it bounds bursts rather than being global; the
  per-conversation cap is the hard limit.
- Addresses are not geocoded; delivery areas are a fixed list per city.
- Bearer tokens do not expire yet. Revoked tokens are refused (`api_tokens.revoked_at`), but
  there is no revoke endpoint or UI yet.
- Search loads dish safety per restaurant, which is fine for 120 restaurants but would need a
  joined query at larger scale.
