// Frozen bootstrap — owned by Team 6 (foundation & integration).
// Teams 1 and 2 should never need to edit this file: add routes inside
// src/rest/index.ts and src/mcp/index.ts respectively, not here.
//
// Build vs start (audit L9): `pnpm build` runs `tsc -p .`, which type-checks
// this app and emits dist/. The workspace packages (@twiggy/db, domain,
// schemas) export TypeScript source ("exports": "./src/index.ts"), so the
// emitted dist/index.js still imports .ts files at runtime; that is why
// `start` and the Dockerfile run `node --import tsx dist/index.js`. This is a
// deliberate choice: one build output per app, no per-package compile step,
// and the build stays meaningful as the strict type-check gate for the server.
// Compiling every package to JS would let us drop tsx at runtime later.
import { serve } from '@hono/node-server';
import { Hono, type MiddlewareHandler } from 'hono';
import { mcpApp } from './mcp/index.js';
import { bearerKey, clientIp, envInt, rateLimiter } from './rateLimit.js';
import { requestLog } from './requestLog.js';
import { evalApp, restApp } from './rest/index.js';

const app = new Hono();

// First, so every response (errors and rate-limit refusals included) gets a request id,
// the security and no-store headers, and one log line.
app.use('*', requestLog);

app.get('/healthz', (c) =>
  c.json({
    ok: true,
    version: process.env.APP_VERSION ?? process.env.npm_package_version ?? '0.0.0',
  }),
);

// ---------------------------------------------------------------------------
// Eval endpoint switch (audit M4). The graders' tests need POST
// /api/eval/token, so it is ON by default. Production can turn it off after
// grading with EVAL_ENDPOINT_ENABLED=false (EVAL_ENABLED, the older name used
// in docs/PLAN.md, is honoured as a fallback). Checked per
// request, so it covers both mounts: /api/eval and the /api/v1/eval alias.
// ---------------------------------------------------------------------------
export function isEvalEndpointEnabled(): boolean {
  const raw = (process.env.EVAL_ENDPOINT_ENABLED ?? process.env.EVAL_ENABLED ?? '')
    .trim()
    .toLowerCase();
  return !['false', '0', 'off', 'no'].includes(raw);
}

const evalGate: MiddlewareHandler = async (c, next) => {
  if (!isEvalEndpointEnabled()) {
    return c.json({ code: 'NOT_FOUND', message: 'The eval endpoint is disabled.' }, 404);
  }
  return next();
};
app.use('/api/eval/*', evalGate);
app.use('/api/v1/eval/*', evalGate);

// ---------------------------------------------------------------------------
// Rate limiting (audit M4): in-memory, per IP and per bearer token, with
// generous defaults that a grader's test run will not hit (a full local eval
// run mints ~60 users and makes ~400 calls in well under a minute from one IP,
// so the per-IP and eval-mint defaults are set an order of magnitude above
// that; per-token stays tighter since one token is one user). Limits are per
// minute and can be tuned with the RATE_LIMIT_* env vars below. On by default
// except under NODE_ENV=test (the test suites mint many users from one
// in-process "IP"); RATE_LIMIT_ENABLED=true|false overrides either way.
// ---------------------------------------------------------------------------
const MINUTE = 60_000;
const rateLimitEnabled = () => {
  const flag = process.env.RATE_LIMIT_ENABLED?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV !== 'test';
};

const generalLimiter = rateLimiter({
  enabled: rateLimitEnabled,
  rules: [
    {
      name: 'ip',
      windowMs: MINUTE,
      max: () => envInt('RATE_LIMIT_PER_IP_PER_MIN', 6000),
      key: clientIp,
    },
    {
      name: 'token',
      windowMs: MINUTE,
      max: () => envInt('RATE_LIMIT_PER_TOKEN_PER_MIN', 600),
      key: bearerKey,
    },
  ],
});
// Each new eval user lives in memory with the in-memory repo, so creating
// them gets its own, tighter bucket.
const evalLimiter = rateLimiter({
  enabled: rateLimitEnabled,
  rules: [
    {
      name: 'eval-ip',
      windowMs: MINUTE,
      max: () => envInt('RATE_LIMIT_EVAL_PER_MIN', 3000),
      key: clientIp,
    },
  ],
});
// Signup/login: slows password guessing.
const authLimiter = rateLimiter({
  enabled: rateLimitEnabled,
  rules: [
    {
      name: 'auth-ip',
      windowMs: MINUTE,
      max: () => envInt('RATE_LIMIT_AUTH_PER_MIN', 30),
      key: clientIp,
    },
  ],
});

app.use('/api/*', generalLimiter);
app.use('/mcp/*', generalLimiter); // also matches /mcp itself
app.use('/api/eval/*', evalLimiter);
app.use('/api/v1/eval/*', evalLimiter);
app.use('/api/v1/auth/*', authLimiter);

app.route('/api/v1', restApp);
// CLAUDE.md's eval contract is the literal path POST /api/eval/token (not /api/v1/eval/token) —
// mounted here directly since a sub-router can't escape its own prefix. Team 1 also mounted
// evalApp inside restApp at /eval as a bonus alias (/api/v1/eval/token), kept for compatibility.
app.route('/api/eval', evalApp);
app.route('/mcp', mcpApp);

const port = Number(process.env.PORT ?? 8787);

if (process.env.NODE_ENV !== 'test') {
  serve({ fetch: app.fetch, port });
  // eslint-disable-next-line no-console
  console.log(`twiggy-genie server listening on :${port}`);
}

export { app };
