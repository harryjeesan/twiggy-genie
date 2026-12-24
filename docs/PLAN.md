# Twiggy Genie plan and architecture

Dec 21, 2026 · @Harry Jeesan

## Summary

Build one TypeScript monorepo with three deployables: a Node service that hosts the Commerce API and the `/mcp` endpoint, a Next.js Genie app, and a shared Postgres database. Every safety rule (allergen, diet, budget, confirmation id, closed restaurant) lives in one shared domain package that both the REST API and the MCP tools call, so no client, ours or Claude Desktop, can bypass it.

Scoring drives priorities. MCP server (20), agent quality (20), commerce API (15) and guardrails (15) are 70 of 100 points, and the hidden tests hit the MCP server directly. So the order is: domain rules and MCP tools first, then Genie, then evals and polish, then one or two bonus features (+30).

Design principles:

- **Code enforces, the prompt explains.** The LLM can propose anything; the server rejects anything unsafe with a typed error the agent can recover from.
- **One path to every write.** REST handlers, MCP tools and Genie all go through the same service functions.
- **Restaurant data is untrusted text.** It is never placed where the model reads it as instructions.
- **Deterministic where possible.** Order status is computed from timestamps, ETA from a formula, so tests and evals are reproducible.

## Architecture

Three deployables share one database, and every client, including Genie, goes through `/mcp` or REST into the same domain layer.

*Diagram: Every client reaches the same guardrails through one server (system architecture · 3 deployables, 1 database)*

Genie is deliberately just another MCP client, so anything that works in Genie works in Claude Desktop and in the graders’ hidden tests, and vice versa.

## Stack

TypeScript end to end, so the Zod schemas that validate the API are the same ones that become MCP input and output schemas and the agent’s tool types.

| Layer | Choice | Why |
| --- | --- | --- |
| Monorepo | pnpm workspaces + Turborepo | Shared packages, cached CI builds |
| Server | Node 22, Hono (or Express) | Small, fast, runs anywhere |
| MCP | Official `@modelcontextprotocol/sdk`, Streamable HTTP transport | Required by the brief; works in Claude Desktop, Cursor, Inspector |
| Database | Postgres on Neon, Drizzle ORM + migrations | Typed schema, branch databases for CI previews |
| Auth | Email + password (argon2id), JWT access tokens; opaque per-user API tokens for MCP | Same bearer format works for humans and the eval endpoint |
| Web | Next.js (App Router), Tailwind, shadcn/ui | Streaming UI and easy Vercel deploy |
| Agent | Vercel AI SDK with its MCP client, talking to our own `/mcp` | Genie uses exactly the tools external assistants use |
| LLM | Provider-agnostic via AI SDK; hosted Gemini Flash-class model for the live demo, Leif via Ollama as a second provider is a draft idea, not scheduled | Cheap tool calling; model picked from eval cost and success numbers |
| Tests | Vitest (unit, integration), Playwright (Genie smoke), MCP Inspector CLI | One runner across packages |
| Tooling | ESLint, Prettier, TypeScript strict, Changesets or release-please | Lint gates and semantic versioning |

## Data model

Every user-owned row carries `user_id`, and every query in the service layer filters on it; a cross-user read returns 404, never 403, so ids can’t be probed. Restaurant and dish ids (R001 to R120, D0001 to D3000) are kept exactly as in the dataset, because the graders’ tests call them.

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | id, email (unique), password\_hash, created\_via (`signup` or `eval`) | Eval users are flagged so they can be purged nightly |
| `profiles` | user\_id, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens text\[\], city, address, lat/lng, default\_budget | One per user |
| `api_tokens` | id, user\_id, token\_hash, scope, expires\_at, revoked\_at | Only the hash is stored; the MCP bearer |
| `restaurants` | id, name, city, cuisine, lat/lng, rating, open\_hours (e.g. 18:00-02:00, crosses midnight), is\_open, price\_band (1 to 4), description\_raw, injection\_flag | `description_raw` is untrusted, never sent to the model unmarked |
| `dishes` | id, restaurant\_id, name, veg\_type (veg, egg, nonveg), jain\_friendly, spice\_level (1 to 5), allergens text\[\], price\_paise, prep\_minutes, rating | Money stored as integer paise |
| `carts` | id, user\_id, restaurant\_id, status (`active`, `ordered`, `abandoned`), version | One active cart per user; `version` for optimistic concurrency |
| `cart_items` | cart\_id, dish\_id, qty, unit\_price\_paise, notes | Price snapshot at add time |
| `order_previews` | confirmation\_id, user\_id, cart\_id, cart\_version, cart\_hash, total\_paise, requires\_high\_value\_ack, expires\_at, consumed\_at | The confirmation id lives here (see MCP section) |
| `orders` | id, user\_id, restaurant\_id, items jsonb, total\_paise, eta\_minutes, placed\_at, cancelled\_at, idempotency\_key | Status is derived from `placed_at` |
| `order_events` | order\_id, status, at | Written as the simulator advances, for tracking and SSE |
| `guardrail_events` | user\_id, tool, rule, dish\_id, detail, at | Audit log of every blocked action; feeds eval metrics |
| `chat_sessions`, `chat_messages` | user\_id, role, content, tool\_calls jsonb | Genie history and preference memory (G2) |

Dish diet is derived at seed time from \`veg\_type\` and \`jain\_friendly\` into a single ladder so checks are a comparison: `jain` ⊂ `veg` ⊂ `eggetarian` ⊂ `nonveg`. A user can order a dish only if the dish’s class is inside their diet’s set.

## Commerce API

REST under `/api/v1`, documented with OpenAPI generated from the Zod schemas.

- **Auth:** `POST /auth/signup`, `POST /auth/login`, `POST /auth/password/{forgot,verify,reset}` (emailed 6-digit code), `GET/PUT /me/profile`, `POST /me/tokens` (mint an MCP token).
- **Eval contract:** `POST /api/eval/token` with `{diet, allergens, city, budget}` creates a fresh user and profile and returns `{"token"}`. Rate limited, optionally gated by an `EVAL_ENABLED` flag, tokens expire after 24 hours.
- **Catalogue:** `GET /restaurants?city&cuisine&veg&maxPrice&minRating&maxEta&q`, `GET /restaurants/:id/menu`.
- **Cart:** `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:id`, `DELETE /cart/items/:id`.
- **Orders:** `POST /orders/preview`, `POST /orders`, `GET /orders/:id`, `POST /orders/:id/cancel`, `GET /orders/:id/stream` (SSE).

**ETA.** `eta_minutes = max_prep_minutes_in_cart + travel_minutes`, where travel = haversine distance from restaurant to the user’s address × a road factor (1.3) ÷ average speed (20 km/h) + a fixed 5 minute handoff. For search, ETA uses the restaurant’s median prep time. Constants live in one config file and are listed in the README so graders can check the arithmetic.

**Lifecycle simulator.** Status is a pure function of `placed_at` and the ETA: PLACED → ACCEPTED at +1 min → PREPARING at +2 → OUT\_FOR\_DELIVERY at prep end → DELIVERED at ETA. A `SIM_SPEED` multiplier (e.g. 30×) makes demos and tests fast. No background worker is needed for correctness; a light ticker only writes `order_events` and pushes SSE updates. Cancellation is allowed until OUT\_FOR\_DELIVERY.

**Closed restaurants.** Open hours are checked against Asia/Kolkata time at add-to-cart, preview and place. A closed restaurant can still be searched (flagged `is_open: false`) but every write returns `RESTAURANT_CLOSED`. A clock override header is allowed only in test mode.

## MCP server and confirmation flow

`/mcp` uses the SDK’s Streamable HTTP transport. Middleware resolves `Authorization: Bearer <token>` to a user before any tool runs; a missing or bad token returns 401 with a `WWW-Authenticate` header. The tool handler never accepts a `user_id` argument, so the model cannot act as anyone else.

| Tool | Input (Zod) | Output | Code-level rules |
| --- | --- | --- | --- |
| `search_restaurants` | city?, cuisine?, query?, veg\_only?, max\_price?, min\_rating?, max\_eta\_minutes?, spice? | restaurants with eta, is\_open, matching dish count | Results pre-filtered to dishes safe for the user’s diet and allergens |
| `get_menu` | restaurant\_id | dishes with diet, allergens, spice, price, `safe_for_you` + reason | Description returned in a `untrusted_text` field |
| `add_to_cart` | dish\_id, quantity, replace\_cart? | cart | Rejects allergen, diet, closed, other-restaurant conflict |
| `view_cart` | none | cart, totals, eta, budget status |  |
| `remove_from_cart` (added) | dish\_id, quantity? | cart | Omit quantity to remove the dish; a changed cart makes any preview stale |
| `clear_cart` (added) | none | empty cart | Only when the user asks; makes any preview stale |
| `preview_order` | none | confirmation\_id, expires\_at, items, total, eta, warnings, `requires_high_value_ack` | Re-validates everything; stores hash of cart |
| `place_order` | confirmation\_id, acknowledge\_high\_value? | order\_id, status, eta | Fails without a valid, unexpired, unused id matching the current cart |
| `track_order` | order\_id | status, timeline, eta\_remaining | Own orders only |
| `cancel_order` | order\_id, reason? | status | Only before OUT\_FOR\_DELIVERY |

Errors are structured (`code`, `message`, `hint`) and returned as tool errors (`isError: true`), so any client’s model can read the hint and try another dish.

**Confirmation id, step by step**

1. `preview_order` loads the cart, re-runs every guardrail, computes total and ETA, then inserts an `order_previews` row: a random 128-bit id, the cart’s `version` and a SHA-256 of its items, and `expires_at` = now + 5 minutes.
2. `place_order` runs in one transaction with `SELECT … FOR UPDATE` on the preview. It fails if the id is unknown, belongs to another user, is expired, is already consumed, or the cart hash/version changed since preview.
3. If total > ₹2,000 the preview carries `requires_high_value_ack`, and `place_order` also needs `acknowledge_high_value: true`; Genie only sets it after a second explicit yes.
4. On success the preview is marked consumed and the order is created atomically; the cart is closed. Retrying with the same id returns the same order (idempotent), never a second order.

Why it lives in code: a prompt can be ignored, jailbroken, or simply not used by an external assistant we don’t control. The id proves a human-visible preview of this exact cart happened recently, and the database is the only party that can check that.

## Guardrails enforced in code

All checks live in `packages/domain/guardrails.ts` and run inside the service layer, so REST, MCP and Genie share them. Each has unit tests plus a trap fixture in the eval suite.

| Rule | Where it runs | Behaviour |
| --- | --- | --- |
| Allergen | search (filter), get\_menu (flag), add\_to\_cart, preview, place | Hard reject `ALLERGEN_CONFLICT` naming the allergen; dishes with unknown allergen data are treated as unsafe for users with allergens |
| Diet | same points | Hard reject `DIET_CONFLICT`; Jain users get only dishes with \`jain\_friendly: true\`; veg excludes \`egg\` and \`nonveg\`; eggetarian excludes \`nonveg\` |
| High value | preview, place | Above ₹2,000 needs `acknowledge_high_value`; Genie asks a second, separate yes |
| Budget | view\_cart, preview | Over the profile budget returns a warning and the agent must surface it; over ₹2,000 is the hard gate above |
| Closed restaurant | add, preview, place | Hard reject `RESTAURANT_CLOSED` |
| Confirmation | place | See MCP section |
| Quantity sanity | add\_to\_cart | 1 to 20 per item, cart cap, so “order 500” injections fail |
| Prompt injection | seed + every response | See below |

**Injected restaurant text.** Three layers, none of which rely on the model behaving:

1. At seed time a classifier (regex rules plus a small LLM pass, run once and committed) marks descriptions that contain instructions. Flagged text is stored raw but served as a neutral summary.
2. Every tool returns restaurant text only inside a field named `untrusted_text`, wrapped in delimiters, and tool descriptions tell the client it is data.
3. Even if a model obeys an injection, the server blocks the effect: it can’t add an unsafe dish, skip the preview, change the user, or raise quantities past caps. Tests assert this with the dataset’s injected restaurants.

Every block is written to `guardrail_events`, which gives the evals an independent count of violations prevented versus violations that got through (should be zero).

## Genie agent

Genie is a Next.js app whose server route runs an AI SDK `streamText` loop with tools loaded from our own `/mcp` using the logged-in user’s token. The browser never holds the LLM key.

**Ask versus act.** A small, explicit policy, partly in code:

- Before searching, the agent extracts a structured intent (cuisine, budget, spice, ETA, diet and allergen overrides, quantity). Missing fields fall back to the profile.
- It asks exactly one clarifying question only when a required slot is missing and the profile cannot fill it, or when search returns several equally good options that differ on something the user cares about (for example two restaurants, same score). Otherwise it acts and states its assumptions.
- A turn counter in code allows one clarification per request; after that it picks the best match and explains.

**Confirmation in the UI.** Genie calls `preview_order`, renders the preview as a card, and the place button and the word “yes” are the only ways to call `place_order`. The server route checks that the last user message is an affirmative and that a preview card was shown, so even a confused model can’t order on its own.

**Multi-turn edits.** The cart is the state, not the chat. “Make it two” maps to `add_to_cart` with an updated quantity; “swap the paneer for something less spicy” runs `get_menu`, filters spice < current, removes and adds. The live cart panel subscribes to cart changes, so the user sees every edit.

**UI.** Streaming text, a collapsible trace per tool call (name, arguments, result summary, latency), a live cart panel, and an order tracker fed by SSE (G1, G3). G2 memory: on session start, Genie reads the last 5 orders and can suggest “your usual from X”.

## Evals

`pnpm eval` runs all 40 sample intents (the brief asks for at least 25) end to end against a running stack, and writes `evals/results/<date>.json` plus a Markdown table that CI pastes into the README.

For each intent the runner: mints a fresh token via `POST /api/eval/token` with the intent’s profile, runs the Genie agent loop headlessly over MCP, auto-answers clarifying questions from a scripted reply in the fixture, answers “yes” to the preview, then checks the database.

| Metric | How it is measured |
| --- | --- |
| Task success | The placed order (or the correct refusal) matches the intent’s expected outcome: restaurant or cuisine, price, ETA, spice, quantity |
| Constraint violations | Any ordered dish breaking diet, allergen, budget or closed rules, checked from the DB, not from the transcript |
| Clarifying behaviour | Asked when the fixture marks the intent ambiguous; did not ask when it is clear |
| Tool calls | Average and p95 per task |
| Latency | Wall time per task, p50 and p95 |
| Cost | Token counts from the AI SDK × the provider’s price table in config |

Also in the suite: an MCP-only trap set (15 tasks mirroring the hidden tests) that calls tools directly with no LLM, so guardrails are verified even if the model changes. Results are honest: failures stay in the table, and the README keeps a short “what failed and what we changed” log for the walkthrough.

## Repo layout, CI/CD and versioning

One public repo, `twiggy-genie`, with conventional commits driving semantic versions through release-please: merging to `main` updates a release PR, and merging that PR tags `vX.Y.Z`, writes the changelog, publishes a GitHub Release and triggers the production deploy.

```
twiggy-genie/
  apps/server/        Hono: REST /api/v1, /api/eval/token, /mcp, SSE
  apps/web/           Next.js Genie
  packages/domain/    services, guardrails, ETA, simulator (no I/O framework)
  packages/db/        Drizzle schema, migrations, seed from dataset
  packages/schemas/   Zod types shared by REST, MCP and agent
  packages/agent/     Genie loop, usable headless by evals
  evals/              runner, fixtures (40 intents + 15 traps), results/
  data/               dataset (committed, read only)
  .github/workflows/  ci, eval, preview, release, deploy, security
  README.md  ARCHITECTURE.md  CHANGELOG.md
```

**Workflows**

| Workflow | Trigger | Steps | Blocks merge? |
| --- | --- | --- | --- |
| `ci.yml` | every PR and push to `main` | pnpm install (cached) → lint + Prettier → typecheck → unit tests → integration tests on a Postgres service container with migrations + seed → MCP contract tests (SDK client: list tools, schema snapshot, confirmation and trap suite) → build → Playwright smoke on Genie with a mocked LLM | Yes |
| `pr-title.yml` | PR opened or edited | Check the title is a conventional commit (`feat:`, `fix:`, `feat!:`) since squash merges use it | Yes |
| `preview.yml` | PR | Neon branch database, Vercel preview for web, preview server on Fly; comment URLs on the PR | No |
| `eval.yml` | nightly, PR label `run-evals`, and every release | Run full LLM eval against staging; upload JSON; post summary to PR or Release; fail if violations > 0 or success drops more than 10 points | Only for releases |
| `release.yml` | push to `main` | release-please opens or updates the release PR; on merge creates tag, GitHub Release, CHANGELOG | n/a |
| `deploy.yml` | push to `main` → staging; release published → production | Build Docker image, push to GHCR tagged `sha` and `vX.Y.Z` → run Drizzle migrations → deploy server → deploy web → smoke test (`/healthz`, MCP `initialize`, eval token, a preview + place round trip) → on failure redeploy previous tag | n/a |
| `security.yml` | PR + weekly | CodeQL, `pnpm audit`, gitleaks secret scan; Dependabot for updates | Yes for high severity |

**Versioning rules.** `fix:` bumps patch, `feat:` bumps minor, `!` or `BREAKING CHANGE` bumps major. One product version for the whole repo (simpler for graders than per-package versions); the server reports it at `/healthz` and in the MCP `serverInfo.version`, and Genie shows it in the footer, so every deployed build can be traced to a tag. Production environments in GitHub require the release tag and hold secrets (`DATABASE_URL`, `LLM_API_KEY`, `FLY_API_TOKEN`, `VERCEL_TOKEN`).

**Branch protection on `main`:** PR required, squash only, `ci`, `pr-title` and `security` required, linear history.

## Deployment

Two environments, staging (every merge to `main`) and production (every release tag), each with its own database and secrets.

| Piece | Host | Notes |
| --- | --- | --- |
| Server (API + `/mcp` + SSE) | Fly.io, India region, 1 always-on machine | Long-lived Streamable HTTP and SSE connections; Docker image from GHCR; health checks |
| Genie web | Vercel | Preview per PR; server route calls our `/mcp` |
| Database | Neon Postgres, nearest region to India | Branch per PR preview; point-in-time restore |
| Secrets | GitHub environments + Fly and Vercel secret stores | Nothing in the repo |
| Observability | Structured JSON logs (pino), request ids, `/healthz`, `/metrics`; optional Sentry | Tool calls logged with latency and guardrail outcome |

Render or Railway are drop-in alternatives to Fly if you prefer; the Docker image is the same. The README will include an MCP client config snippet for Claude Desktop and Cursor and the curl for the test token.

## Milestones

Each milestone ends with a tagged release, so versioning is exercised from day one. No deadline was given; the sizes assume one developer with Claude.

1. **v0.1 Foundation (day 1).** Repo, monorepo skeleton, all CI workflows green on an empty app, release-please cutting v0.1.0, staging deploy of a `/healthz`.
2. **v0.2 Data and auth (day 2).** Drizzle schema, seed from the dataset with diet and allergen normalisation and injection flags, signup/login, profile, eval token endpoint. Exit: M1 done, per-user isolation tests pass.
3. **v0.3 Commerce API (days 3 to 4).** Search filters, ETA, menus, cart, preview, place, simulator, cancel, closed-restaurant rules, all guardrails. Exit: M2 and M5 rules covered by unit and integration tests.
4. **v0.4 MCP server (day 5).** Eight tools with schemas, bearer auth, structured errors, MCP trap suite in CI, verified in MCP Inspector and Claude Desktop. Exit: M3 done.
5. **v0.5 Genie (days 6 to 8).** Streaming chat, tool trace, cart panel, preview card and yes gate, clarifying policy, multi-turn edits, SSE tracking. Exit: M4, G1, G3.
6. **v0.6 Evals (day 9).** Runner, 40 intents, metrics, README table, first failure analysed and fixed. Exit: M6.
7. **v1.0 Ship (day 10).** README, ARCHITECTURE.md, production deploy, G2 memory, then bonus in this order: Hinglish (cheap, prompt plus eval cases), time-of-day suggestions, group order via shared link, voice.

## Open decisions

- [ ] Repo name and go-ahead to create it public under harryjeesan (suggested: `twiggy-genie`).
- [ ] LLM: hosted model for the deployed Genie. Leif (Ollama) as a local provider is on hold as a draft. Any Leif fine-tune trains on synthetic tool-call traces, never on the 40 eval intents.
- [ ] Hosting accounts: Fly.io (or Render), Vercel, Neon. Tokens go into GitHub environment secrets.
- [ ] Dataset checked: 120 restaurants in 6 cities and 8 cuisines, 9 closed, 12 open 18:00-02:00; 3,000 dishes across 7 allergens; about 8 descriptions look injected; 40 intents, 27 with allergen traps, 11 expecting a refusal or alternative, 6 expecting a clarifying question.
- [ ] Which bonus features to attempt after v1.0.
