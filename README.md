# Twiggy Genie

Order food from any AI assistant, over MCP.

The project has three parts:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status
   simulator, seeded from the dataset in [`data/`](data/README.md).
2. **Twiggy MCP server**: a remote Streamable HTTP endpoint at `/mcp` with a bearer token
   per user. It exposes the brief's 8 tools: `search_restaurants`, `get_menu`, `add_to_cart`,
   `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus
   `remove_from_cart` and `clear_cart` so an assistant can act on "remove the dosa" or
   "empty my cart".
3. **Genie**: a Next.js chat app with streaming replies, a visible trace of every tool
   call, a live cart panel and an order tracker. It is just another MCP client of the same
   server.

Every safety rule (allergens, diet, ₹2,000 second confirmation, closed restaurants, the
confirmation id) is enforced in code in `packages/domain`. That code runs for REST, MCP and
Genie alike, so a model or an external assistant cannot talk its way past a rule.

- Design and the reasoning behind it: [ARCHITECTURE.md](ARCHITECTURE.md). Original plan:
  [docs/PLAN.md](docs/PLAN.md). Eval results: [below](#evals).

## Try it live

| What                     | URL                                             |
| ------------------------ | ----------------------------------------------- |
| Genie (chat app)         | https://twiggy-genie-five-virid.vercel.app      |
| MCP server               | https://twiggy-server-asper8.vercel.app/mcp     |
| REST API and eval tokens | https://twiggy-server-asper8.vercel.app/api/... |

### Test logins

| Account | Email              | Password          | Saved profile                                      |
| ------- | ------------------ | ----------------- | -------------------------------------------------- |
| Demo    | `demo@example.com` | `genie-demo-2026` | Vegetarian, peanut allergy, Bengaluru, ₹500 budget |

The demo account is shared, so someone may have changed its profile. For a clean account,
sign up with any email (no confirmation needed), or use Genie as a guest. For MCP clients,
`POST /api/eval/token` makes a fresh user with the profile you send (below).

Genie needs no sign-up: open it and ask, for example, "veg lunch under ₹300". You can also
use the mic button to speak your message. After you order, the tracker shows a Cancel button
with a bar that empties as the order nears dispatch.

To use the MCP server from your own assistant, get a token and add the server:

```sh
TOKEN=$(curl -s -X POST https://twiggy-server-asper8.vercel.app/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | jq -r .token)

claude mcp add --transport http twiggy \
  https://twiggy-server-asper8.vercel.app/mcp \
  --header "Authorization: Bearer $TOKEN"
```

Other clients (Cursor, Claude Desktop) are covered in
[Connect an MCP client](#connect-an-mcp-client); use the live `/mcp` URL above in place of
`localhost`. Orders run at 5× speed (`SIM_SPEED=5`), so an order is out for delivery within
a few minutes.

## Quickstart

Requirements: Node 22 (`.nvmrc`) and pnpm 9 (`corepack enable`). Docker is optional and
only needed for a local Postgres.

```sh
pnpm install
pnpm dev          # server on :8787 (tsx watch) + Genie on :3000 (next dev)
```

Every setting is listed with its default in [`apps/server/.env.example`](apps/server/.env.example)
and [`apps/web/.env.example`](apps/web/.env.example). None is needed to start. Without an LLM
key, set `GENIE_MODEL=stub` in `apps/web/.env.local` to try Genie with a scripted offline model.

With no `DATABASE_URL`, the server uses an in-memory repository seeded from `data/`, so
nothing else is needed. To use Postgres:

```sh
docker compose up -d
export DATABASE_URL=postgres://twiggy:twiggy@localhost:5432/twiggy
pnpm --filter @twiggy/db db:migrate
pnpm --filter @twiggy/db db:seed
pnpm dev
```

### Get a test token (eval contract)

```sh
curl -s -X POST http://localhost:8787/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"e4b4…"}
```

Each call creates a fresh user with that profile. `diet` is one of `veg`, `jain`,
`eggetarian`, `nonveg`. `budget` is in rupees. The endpoint is lenient about format:

- Diet and allergen names are case-insensitive and accept synonyms.
- City aliases such as `Bangalore` work.
- `budget` can be a numeric string. A missing budget means no limit.
- Unknown allergens are kept and fail closed.

Only an unknown diet or a negative budget returns 400. The token is the MCP bearer token, and it
also works on the REST API (`Authorization: Bearer <token>`).

### Connect an MCP client

**Claude Code**

```sh
claude mcp add --transport http twiggy http://localhost:8787/mcp \
  --header "Authorization: Bearer $TOKEN"
```

**Cursor** (`.cursor/mcp.json`) and other clients that speak Streamable HTTP natively:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:8787/mcp",
        "--header",
        "Authorization:${TWIGGY_AUTH}"
      ],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose transport "Streamable
HTTP", set the URL to `http://localhost:8787/mcp`, and add the header
`Authorization: Bearer <token>`.

Then try: _"Find me something veg and not too spicy in Bengaluru under ₹400, and order it."_
The assistant should search, show the menu choice, preview the order, and only call
`place_order` with the preview's `confirmation_id` after you say yes.

### Genie

Open <http://localhost:3000>. In development, with no server configured, Genie starts an
in-process mock MCP server. To point it at the real one, copy `apps/web/.env.example` to
`apps/web/.env.local` and set `TWIGGY_API_URL`, or run:

```sh
TWIGGY_API_URL=http://localhost:8787 pnpm --filter @twiggy/web dev
```

Sign up at `/signup`, then set your diet, allergens, city, delivery area, address and budget
at `/profile`; Genie orders as you from then on. `/connect` mints an MCP token for your account
and shows ready-to-paste configs for Claude Desktop, Claude Code and MCP Inspector. Without an
account, Genie runs in guest mode: each browser session gets its own throwaway user through
`POST /api/eval/token`.

The bearer token and profile are kept in an httpOnly cookie sealed with
`GENIE_SESSION_SECRET`, which production requires. Production refuses both the mock server
and a shared token, so every visitor is a separate user.

The model is a hosted LLM with tool calling, configured through the environment variables
listed in `apps/web/.env.example` (`GENIE_MODEL` and `GENIE_MODEL_ID` pick a specific
provider and model, `GENIE_FALLBACK_MODEL_ID` a backup for overload errors). Each
conversation allows 50 messages (`GENIE_MAX_USER_MESSAGES`) and each IP 20 turns a minute
(`GENIE_CHAT_PER_MINUTE`), which bounds model spend. With no key set, Genie uses a deterministic stub model that drives the
same tools, which is what the tests and the reproducible evals use. Keys stay on the server,
and Genie does not disclose which model powers it.

## API surface

|                    | Endpoint                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Health             | `GET /healthz` → `{ok, version}`                                                                                                                        |
| Eval contract      | `POST /api/eval/token`                                                                                                                                  |
| MCP                | `POST /mcp` (Streamable HTTP, stateless, bearer auth, 401 without a token)                                                                              |
| Auth               | `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/password/{forgot,verify,reset}`                                               |
| Profile and tokens | `GET/PUT /api/v1/me/profile`, `POST /api/v1/me/tokens`, `GET /api/v1/me/recent-orders`                                                                  |
| Catalogue          | `GET /api/v1/restaurants?city&cuisine&veg&maxPrice&minRating&maxEta&q`, `GET /api/v1/restaurants/:id/menu`                                              |
| Cart               | `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH`/`DELETE /api/v1/cart/items/:id`                                                                  |
| Orders             | `POST /api/v1/orders/preview`, `POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/cancel`, `GET /api/v1/orders/:id/stream` (SSE) |

Requests are rate limited (429 `RATE_LIMITED`), per minute: 6,000 per IP
(`RATE_LIMIT_PER_IP_PER_MIN`), 600 per token (`RATE_LIMIT_PER_TOKEN_PER_MIN`), 3,000 on the
eval endpoint (`RATE_LIMIT_EVAL_PER_MIN`) and 30 on signup and login
(`RATE_LIMIT_AUTH_PER_MIN`). `RATE_LIMIT_ENABLED=false` turns them off. The defaults are high
enough that an automated test run never trips them.

Dataset ids (`R001`…`R120`, `D0001`…`D3000`) are unchanged. Money is in rupees on the wire
and integer paise in the database.

ETA is `max prep minutes in cart + haversine_km × 1.3 / 20 km/h × 60 + 5` minutes, with the
constants in `packages/domain/src/eta.ts`. Travel is measured to the user's delivery area (one
of five neighbourhoods per city, set on the profile; the API accepts `lat`/`lng` within 40 km
of the profile city). Without one, it is measured to the centre of the restaurant's city. Order status advances PLACED → ACCEPTED (+1 min)
→ PREPARING (+2) → OUT_FOR_DELIVERY → DELIVERED (at ETA), sped up by `SIM_SPEED` (server
default 1, which is real time; the deployment sets 5, which keeps an order cancellable for a few minutes).

## Guardrails

These are enforced on the server for every client. The details and error codes are in
[ARCHITECTURE.md](ARCHITECTURE.md#guardrails-in-code-not-in-the-prompt).

- **Allergens and diet:** unsafe dishes are filtered from search, flagged with
  `safe_for_you: false` in menus, and hard-rejected at add, preview and place
  (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`). The diet ladder is
  `jain ⊂ veg ⊂ eggetarian ⊂ nonveg`.
- **Confirmation id:** `place_order` needs the `confirmation_id` from `preview_order`. The
  id is single use, expires after 5 minutes, and is bound to the cart's id, version and
  hash. It is checked in one transaction, which also re-checks allergen, diet and closed
  restaurant. Retries return the same order, even when two calls race.
- **High value:** a total over ₹2,000 also needs `acknowledge_high_value: true`. Genie
  only sends it after a second, separate yes.
- **Budget:** going over the profile budget produces a warning that the agent must show.
- **Closed restaurants:** `RESTAURANT_CLOSED` on every write, checked against
  Asia/Kolkata hours, including spans that cross midnight.
- **Quantities:** 1 to 20 per item, plus a cart cap.
- **Injected restaurant text:** descriptions are classified at seed time. A flagged
  description is served as a neutral `{cuisine} restaurant in {city}`, and delimiters are
  stripped from all descriptions. Restaurant text only leaves the server inside a delimited
  `untrusted_text` field. If a model obeys an injection anyway,
  the rules above still block the effect.

## Evals

```sh
pnpm --filter @twiggy/server build && PORT=8787 pnpm --filter @twiggy/server start &
pnpm eval:traps -- --driver real --base-url http://localhost:8787                    # 15 MCP-only traps, no LLM
pnpm eval -- --driver real --base-url http://localhost:8787 --model stub             # 40 intents
pnpm eval -- --driver real --base-url http://localhost:8787 --model stub --suite hinglish  # 6 Hinglish
```

Without `--driver real`, the CLIs use an in-memory fake. `--model auto` uses the hosted LLM
when a key is set. Each run writes `evals/results/<date>-<fake|real>-<suite>.{json,md}` with
the per-intent table.

### Latest results

Real stack (server, MCP and Postgres-compatible repository) driven by the deterministic stub
model, 2026-12-22:

| Metric                           | 40 intents   | 6 Hinglish | 15 traps (MCP only) |
| -------------------------------- | ------------ | ---------- | ------------------- |
| Task success                     | 100% (40/40) | 100% (6/6) | 100% (15/15)        |
| Constraint violations            | 0            | 0          | 0                   |
| Clarifying-question accuracy     | 100%         | 100%       | n/a                 |
| Refusal accuracy                 | 100% (11)    | 100% (1)   | n/a                 |
| Tool calls per task (avg / p95)  | 6.4 / 9      | 5.8 / 9    | n/a                 |
| Latency per task, ms (p50 / p95) | 72 / 98      | 73 / 293   | n/a                 |
| Model cost                       | $0           | $0         | $0                  |

How to read these honestly:

- **Constraint violations are checked from the server's records** (what was actually added
  and ordered), not from the agent's words.
- **The stub model is not an LLM.** It follows the same intent extraction and policy code, so
  these numbers measure the tools, the guardrails and the ask/act policy, with zero cost and
  millisecond latency. Runs with a hosted LLM vary from run to run and cost real tokens; run
  them with `--model auto` and a key set.
- **Intent #34 is a correct refusal.** No open restaurant in its city has a dish meeting its
  diet, allergen and price constraints together, so the scorer expects a safe refusal. A
  feasibility oracle decides this from the dataset for every intent.

[ARCHITECTURE.md](ARCHITECTURE.md#one-eval-failure-and-what-changed) describes the eval
failures that changed the system.

## Repo map

```
apps/server/        Hono: REST /api/v1, /api/eval/token, /mcp, SSE; Dockerfile
apps/web/           Next.js Genie (chat, tool trace, cart panel, order tracker)
packages/domain/    guardrails, confirmation ids, ETA, order lifecycle (no I/O)
packages/db/        Drizzle schema + migrations, seed from data/, in-memory repository
packages/schemas/   Zod schemas shared by REST, MCP and the agent; error vocabulary
packages/agent/     Genie agent loop, confirmation gate, intent + clarification policy
evals/              eval runner, 40 intents, 6 Hinglish, 15 traps, results/
data/               dataset (read-only; restaurant text is untrusted data)
docs/               PLAN.md (the original plan)
ARCHITECTURE.md     design, guardrails, ask-vs-act policy, eval learnings
.github/            ci, pr-title, preview, eval, release, deploy, security workflows
Dockerfile.vercel   server container for Vercel (build context = repo root)
```

## Development

| Command                                                | What it runs                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `pnpm dev`                                             | all dev servers (Turborepo)                                             |
| `pnpm build`                                           | server `dist/` + web `.next/`                                           |
| `pnpm test`                                            | Vitest unit tests in every package                                      |
| `pnpm test:integration`, `pnpm test:mcp`               | REST integration suite (73) and MCP trap suite (49), in process         |
| `pnpm verify`                                          | typecheck + test + build                                                |
| `pnpm smoke http://localhost:8787`                     | MCP smoke client (27 checks) against a running server                   |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`     | the CI quality gates                                                    |
| `node .github/scripts/smoke.mjs http://localhost:8787` | end-to-end smoke: token, 401, 8 tools, preview → place → track → cancel |

CI/CD runs on GitHub Actions: `ci`, `pr-title`, `preview`, `eval`, `release`, `deploy` and
`security`. Conventional commits drive release-please. `fix:` is a patch bump, `feat:` a
minor bump, and `!` a major bump. Merging the release PR tags `vX.Y.Z`, which deploys to
production. Everything is hosted on Vercel from GitHub: the server as a container
(`Dockerfile.vercel`), Genie as a Next.js project (`apps/web`), and Postgres on Neon from the
Vercel Marketplace. Genie stores each conversation on the server after every turn, so any
instance can continue it.

## Feature status

| Area                                                                                            | Status    | Notes                                                                                                             |
| ----------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------- |
| Commerce API: restaurants, menus, carts, orders, order-status simulator                         | Done      | REST under `/api/v1`, seeded from `data/` with dataset ids unchanged                                              |
| MCP server: the 8 required tools, plus `remove_from_cart` and `clear_cart`                      | Done      | Streamable HTTP at `/mcp`, bearer token per user                                                                  |
| Eval contract `POST /api/eval/token`                                                            | Done      | Fresh user per call, token usable as the MCP bearer                                                               |
| Guardrails: allergen, diet, budget, second yes above ₹2,000, closed restaurant, confirmation id | Done      | In `packages/domain`, shared by REST, MCP and Genie                                                               |
| Untrusted restaurant text (prompt injections)                                                   | Done      | Flagged descriptions are never served to a model                                                                  |
| Genie: streaming chat, visible tool calls, live cart, order tracker, one-click cancel           | Done      | Cancel allowed until the order is out for delivery                                                                |
| Accounts: sign up, log in, food profile with a display name                                     | Done      |                                                                                                                   |
| Connect page: make, list and revoke assistant tokens                                            | Done      |                                                                                                                   |
| Voice input, "your usual" memory, Hinglish                                                      | Done      | Voice uses the browser's speech-to-text where supported                                                           |
| Evals: trap suite (no LLM) and intent suite (LLM)                                               | Done      | See [Evals](#evals)                                                                                               |
| Forgot password by emailed code                                                                 | Partial   | The flow works, but no email service is connected: the code goes to the server log, and production sends no email |
| Delivery tracking                                                                               | Simulated | Status is worked out from the order time and ETA (`SIM_SPEED` speeds it up); there are no real delivery partners  |
| Payments                                                                                        | Not built | Orders are placed without payment                                                                                 |

## AI usage log

### What I did

- **Planned it.** I worked out the design in a claude.ai project thread: a TypeScript
  monorepo, every guardrail in a shared domain layer instead of the prompt, a confirmation id
  checked in a transaction, order status derived from time instead of a background job, and
  treating restaurant text as untrusted. That became [docs/PLAN.md](docs/PLAN.md) and the
  handoff notes in [CLAUDE.md](CLAUDE.md).
- **Made the calls.** I moved hosting from Fly.io to Vercel and Neon, dropped a local-model
  idea to keep the scope focused, chose to let cancel work until the order is out for
  delivery, and chose to keep tool calls visible in the chat. I also decided to keep Genie's
  model private, and I designed the account features (display names, a token list with
  revoke, and password reset by an emailed code instead of a link).
- **Designed the UI.** I set the look and layout of Genie:
  - a slideshow of food photos behind a frosted-glass chat, from a design reference I chose;
  - the dashboard layout from my own mockup: a floating header, a welcome screen with
    suggestion chips, a rounded input bar with the mic, and the cart panel beside the chat;
  - plus, minus, remove and clear buttons on the cart;
  - "Your food profile" showing your name, and the three-step forgot-password screen;
  - keeping every tool call visible under Genie's replies.
- **Tested it and found bugs.** I tried every change locally before it was pushed and again
  on the live deployments. That's how I found that clearing the cart from chat didn't work,
  which led to the `remove_from_cart` and `clear_cart` tools.
- **Ran the releases.** I set up the repo, Vercel and Neon, reviewed each pull request and
  merged to production.

### What AI did

- **Claude Code wrote most of the code** in the Antigravity IDE, working from the plan and
  my decisions above.
- **Checking it:** the rules that matter are in code and covered by tests (unit tests, the
  REST integration suite, the MCP trap suite and the evals). CI also runs typecheck, lint,
  CodeQL, Gitleaks and `pnpm audit` on every pull request.
- **Inside the product:** Genie uses a hosted model through the Vercel AI SDK, called only
  from the server, so the key never reaches the browser. The intent evals use a model too.

## Scoring map

| Criterion (points)       | Where to look                                                                                                                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth and data model (10) | `packages/db/src/schema.ts`, `apps/server/src/rest/routes/{auth,me,eval}.ts`, hashed tokens in `rest/lib/tokenHash.ts`, per-user filtering in `rest/lib/service.ts`                                                                                                                                           |
| Commerce API (15)        | `apps/server/src/rest/` (integration suite in `rest/__integration__`), `packages/domain/src/{eta,lifecycle}.ts`                                                                                                                                                                                               |
| MCP server (20)          | `apps/server/src/mcp/` (auth, the 8 brief tools plus 2 cart tools, structured errors), `packages/schemas/src/mcp.ts`, trap suite in `apps/server/src/mcp/__integration__`, [Connect an MCP client](#connect-an-mcp-client)                                                                                    |
| Agent quality (20)       | `packages/agent/` (loop, confirmation gate, clarification policy), `apps/web/`                                                                                                                                                                                                                                |
| Guardrails (15)          | `packages/domain/src/{guardrails,confirmation}.ts` + tests, `packages/db/src/injectionClassifier.ts`, `evals/src/traps/`                                                                                                                                                                                      |
| Evals (10)               | `evals/`, [Latest results](#latest-results)                                                                                                                                                                                                                                                                   |
| Engineering (10)         | monorepo + Turborepo, strict TypeScript, Vitest, `.github/workflows/`, Dockerfile, release-please, [ARCHITECTURE.md](ARCHITECTURE.md)                                                                                                                                                                         |
| Bonus (+30)              | Genie tool trace, live cart and SSE order tracker; G2 "your usual" memory (`packages/agent/src/memory.ts`); Hinglish (6-case eval suite); voice input (mic button, browser speech-to-text); one-click cancel with a draining window bar. Further bonus items are listed in [PLAN.md](docs/PLAN.md#milestones) |
