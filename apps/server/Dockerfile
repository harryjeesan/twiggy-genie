# Twiggy Commerce API + MCP server image.
# Build context MUST be the repo root (pnpm workspace), e.g.:
#   docker build -f apps/server/Dockerfile -t twiggy-server .
#   docker run --rm -p 8787:8787 twiggy-server   # in-memory repo, no DATABASE_URL
#
# Turborepo "prune" pattern: the image only contains @twiggy/server and the
# workspace packages it depends on (db, domain, schemas), plus two
# root files `turbo prune` does not carry: tsconfig.base.json (every package
# tsconfig extends it) and data/ (the seed dataset, read at runtime by
# @twiggy/db's in-memory repository and by `pnpm db:seed`).
#
# Runtime note: the workspace packages export TypeScript source
# ("exports": "./src/index.ts"), so the compiled apps/server/dist/index.js
# is started with the tsx loader (`node --import tsx`), which resolves those
# imports. Verified locally against a pruned tree with .github/scripts/smoke.mjs.

ARG NODE_VERSION=22

# ---- base --------------------------------------------------------------
FROM node:${NODE_VERSION}-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    TURBO_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# corepack reads "packageManager": "pnpm@9.15.9" from the root package.json.
RUN corepack enable

# ---- pruner: compute the minimal subset of the monorepo for the server -
FROM base AS pruner
WORKDIR /app
RUN npm install -g turbo@^2.3.3
COPY . .
RUN turbo prune @twiggy/server --docker

# ---- installer: install deps, then build -------------------------------
FROM base AS installer
WORKDIR /app

# Dependencies first (pruned manifests + lockfile) so this layer is cached
# until a package.json or the lockfile changes.
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# Pruned source + the root files prune leaves out, then build the server.
COPY --from=pruner /app/out/full/ .
COPY tsconfig.base.json ./
RUN pnpm turbo run build --filter=@twiggy/server

# ---- runner: production image -------------------------------------------
FROM base AS runner
WORKDIR /app

RUN groupadd --system --gid 1001 twiggy \
  && useradd --system --uid 1001 --gid twiggy --no-create-home twiggy

# node_modules keeps dev deps on purpose: tsx is the runtime loader (above)
# and drizzle/tsx run `pnpm db:migrate` / `pnpm db:seed` from this image.
COPY --from=installer --chown=twiggy:twiggy /app .
COPY --chown=twiggy:twiggy data ./data

USER twiggy

ENV NODE_ENV=production \
    PORT=8787
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--import", "tsx", "apps/server/dist/index.js"]
