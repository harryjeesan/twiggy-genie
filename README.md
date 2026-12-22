# Twiggy Genie

Order food from any AI assistant, over MCP.

The project has three parts:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status
   simulator, seeded from the dataset in [`data/`](data/README.md).
2. **Twiggy MCP server**: a remote Streamable HTTP endpoint at `/mcp` with a bearer token
   per user. It exposes 8 tools: `search_restaurants`, `get_menu`, `add_to_cart`,
   `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
3. **Genie**: a Next.js chat app with streaming replies, a visible trace of every tool
   call, a live cart panel and an order tracker. It is just another MCP client of the same
   server.

Every safety rule (allergens, diet, ₹2,000 second confirmation, closed restaurants, the
confirmation id) is enforced in code in `packages/domain`. That code runs for REST, MCP and
Genie alike, so a model or an external assistant cannot talk its way past a rule.

- Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Plan and rationale:
  [docs/PLAN.md](docs/PLAN.md). Hosting and CI/CD: [docs/DEPLOY.md](docs/DEPLOY.md).
  MCP usage: [docs/MCP.md](docs/MCP.md). Eval results: [evals/RESULTS.md](evals/RESULTS.md).

## Quickstart

Requirements: Node 22 (`.nvmrc`) and pnpm 9 (`corepack enable`). Docker is optional and
only needed for a local Postgres.

```sh
pnpm install
pnpm dev          # server on :8787 (tsx watch) + Genie on :3000 (next dev)
```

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
in-process mock MCP server. To point it at the real one:

```sh
TWIGGY_API_URL=http://localhost:8787 pnpm --filter @twiggy/web dev
```

Each browser session mints its own Twiggy user through `POST /api/eval/token`. The token
and profile are kept in an httpOnly cookie sealed with `GENIE_SESSION_SECRET`, which
production requires. Production refuses both the mock server and a shared token, so every
visitor is a separate user.

The LLM is chosen from env:

1. `ANTHROPIC_API_KEY` is tried first (default model `claude-sonnet-5-5`).
2. Then `GOOGLE_GENERATIVE_AI_API_KEY` (default `gemini-3.6-flash`).
3. With neither, Genie uses a deterministic stub model.

`GENIE_MODEL=<provider>:<model-id>` or `GENIE_MODEL=stub` and `GENIE_MODEL_ID` override
the choice. Keys stay on the server. Genie does not disclose which model powers it.

## API surface

|                    | Endpoint                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Health             | `GET /healthz` → `{ok, version}`                                                                                                                        |
| Eval contract      | `POST /api/eval/token`                                                                                                                                  |
| MCP                | `POST /mcp` (Streamable HTTP, stateless, bearer auth, 401 without a token)                                                                              |
| Auth               | `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`                                                                                                   |
| Profile and tokens | `GET/PUT /api/v1/me/profile`, `POST /api/v1/me/tokens`, `GET /api/v1/me/recent-orders`                                                                  |
| Catalogue          | `GET /api/v1/restaurants?city&cuisine&veg&maxPrice&minRating&maxEta&q`, `GET /api/v1/restaurants/:id/menu`                                              |
| Cart               | `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH`/`DELETE /api/v1/cart/items/:id`                                                                  |
| Orders             | `POST /api/v1/orders/preview`, `POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/cancel`, `GET /api/v1/orders/:id/stream` (SSE) |

Requests are rate limited per IP and per token (429 `RATE_LIMITED`). The limits are
generous, and the `RATE_LIMIT_*` variables listed in
[ARCHITECTURE.md](docs/ARCHITECTURE.md#eval-token-and-rate-limits) tune them.

Dataset ids (`R001`…`R120`, `D0001`…`D3000`) are unchanged. Money is in rupees on the wire
and integer paise in the database.

ETA is `max prep minutes in cart + haversine_km × 1.3 / 20 km/h × 60 + 5` minutes, with the
constants in `packages/domain/src/eta.ts`. When the user has no coordinates, travel is
measured from the restaurant to the centre of its city. Order status advances PLACED → ACCEPTED (+1 min)
→ PREPARING (+2) → OUT_FOR_DELIVERY → DELIVERED (at ETA), sped up by `SIM_SPEED` (server
default 1, which is real time; `fly.toml` sets 30).

## Guardrails

These are enforced on the server for every client. The details and error codes are in
[ARCHITECTURE.md](docs/ARCHITECTURE.md#guardrails-code-not-prompt).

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
when a key is set. Results on the real stack with the stub model are traps **15/15**,
intents **40/40** and Hinglish **6/6**, with 0 constraint violations. Intent #34 has no valid
dish in the dataset, so the correct outcome is a safe refusal, and the scorer counts it as a pass.

Results go to `evals/results/<date>-<fake|real>-{intents,hinglish,traps}.{json,md}`. The summary, metrics (task
success, constraint violations checked from the database, clarifying behaviour, tool calls,
latency, cost) and the "what failed and what we changed" log are in
**[evals/RESULTS.md](evals/RESULTS.md)**.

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
docs/               PLAN.md, ARCHITECTURE.md, DEPLOY.md, MCP.md
.github/            ci, pr-title, preview, eval, release, deploy, security workflows
fly.toml            Fly.io config for the server (build context = repo root)
```

## Development

| Command                                                | What it runs                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `pnpm dev`                                             | all dev servers (Turborepo)                                             |
| `pnpm build`                                           | server `dist/` + web `.next/`                                           |
| `pnpm test`                                            | Vitest unit tests in every package                                      |
| `pnpm test:integration`, `pnpm test:mcp`               | REST integration suite (54) and MCP trap suite (46), in process         |
| `pnpm verify`                                          | typecheck + test + build                                                |
| `pnpm smoke http://localhost:8787`                     | MCP smoke client (27 checks) against a running server                   |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`     | the CI quality gates                                                    |
| `node .github/scripts/smoke.mjs http://localhost:8787` | end-to-end smoke: token, 401, 8 tools, preview → place → track → cancel |

CI/CD runs on GitHub Actions: `ci`, `pr-title`, `preview`, `eval`, `release`, `deploy` and
`security`. Conventional commits drive release-please. `fix:` is a patch bump, `feat:` a
minor bump, and `!` a major bump. Merging the release PR tags `vX.Y.Z`, which deploys to
production. The server is hosted on Fly.io, the web app on Vercel and the database on Neon.
See [docs/DEPLOY.md](docs/DEPLOY.md).

## Scoring map

| Criterion (points)       | Where to look                                                                                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth and data model (10) | `packages/db/src/schema.ts`, `apps/server/src/rest/routes/{auth,me,eval}.ts`, hashed tokens in `rest/lib/tokenHash.ts`, per-user filtering in `rest/lib/service.ts`                                            |
| Commerce API (15)        | `apps/server/src/rest/` (integration suite in `rest/__integration__`), `packages/domain/src/{eta,lifecycle}.ts`                                                                                                |
| MCP server (20)          | `apps/server/src/mcp/` (auth, 8 tools, structured errors), `packages/schemas/src/mcp.ts`, trap suite in `apps/server/src/mcp/__integration__`, [docs/MCP.md](docs/MCP.md)                                      |
| Agent quality (20)       | `packages/agent/` (loop, confirmation gate, clarification policy), `apps/web/`                                                                                                                                 |
| Guardrails (15)          | `packages/domain/src/{guardrails,confirmation}.ts` + tests, `packages/db/src/injectionClassifier.ts`, `evals/src/traps/`                                                                                       |
| Evals (10)               | `evals/`, [evals/RESULTS.md](evals/RESULTS.md)                                                                                                                                                                 |
| Engineering (10)         | monorepo + Turborepo, strict TypeScript, Vitest, `.github/workflows/`, Dockerfile, release-please, [ARCHITECTURE.md](docs/ARCHITECTURE.md)                                                                     |
| Bonus (+30)              | Genie tool trace, live cart and SSE order tracker; G2 "your usual" memory (`packages/agent/src/memory.ts`); Hinglish (6-case eval suite). Further bonus items are listed in [PLAN.md](docs/PLAN.md#milestones) |
