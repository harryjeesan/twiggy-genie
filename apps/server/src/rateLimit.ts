// A small in-memory fixed-window rate limiter for Hono (audit M4). Hono has no
// built-in limiter and the limits here are deliberately generous, so this
// avoids a dependency. State is per process: with several server instances
// each one counts on its own, which is fine for abuse protection (it bounds
// how fast one client can create users or guess passwords) but is not a
// precise quota. Owned by Team 6 with apps/server/src/index.ts.
import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';

export interface RateLimitRule {
  /** Bucket name; keeps counters of different rules apart. */
  name: string;
  /** Max requests per key per window. Read on every request, so it can come from env. */
  max: () => number;
  windowMs: number;
  /** Returns the key to count against, or `undefined` to skip this rule for the request. */
  key: (c: Context) => string | undefined;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Forget expired buckets once the map gets this big, so memory stays bounded. */
const SWEEP_THRESHOLD = 10_000;

export interface RateLimiterOptions {
  rules: RateLimitRule[];
  /** Read on every request; return false to let everything through. */
  enabled?: () => boolean;
  now?: () => number;
}

/**
 * Builds a middleware that applies every rule in order and answers 429 with
 * `Retry-After` as soon as one is exceeded. A request that is rejected still
 * counts against the rules it was checked against, so hammering doesn't reset
 * anything.
 */
export function rateLimiter(opts: RateLimiterOptions): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();
  const now = opts.now ?? Date.now;
  // The same limiter can be mounted on overlapping paths (Hono's `/mcp/*`
  // also matches `/mcp`); count each request once per limiter.
  const seen = new WeakSet<Request>();

  const sweep = (t: number) => {
    for (const [k, b] of buckets) if (b.resetAt <= t) buckets.delete(k);
  };

  return async (c, next) => {
    if (opts.enabled && !opts.enabled()) return next();
    if (seen.has(c.req.raw)) return next();
    seen.add(c.req.raw);
    const t = now();
    if (buckets.size > SWEEP_THRESHOLD) sweep(t);

    for (const rule of opts.rules) {
      const key = rule.key(c);
      if (key === undefined) continue;
      const id = `${rule.name}:${key}`;
      let bucket = buckets.get(id);
      if (!bucket || bucket.resetAt <= t) {
        bucket = { count: 0, resetAt: t + rule.windowMs };
        buckets.set(id, bucket);
      }
      bucket.count += 1;
      const max = rule.max();
      if (bucket.count > max) {
        const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - t) / 1000));
        c.header('Retry-After', String(retryAfter));
        return c.json(
          {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please slow down and try again shortly.',
            hint: `Retry after ${retryAfter} second(s).`,
          },
          429,
        );
      }
    }
    return next();
  };
}

/**
 * Best-effort client IP. Behind Fly's proxy `Fly-Client-IP` is set by the
 * proxy itself; `X-Forwarded-For` / `X-Real-IP` cover other proxies. With no
 * proxy header, fall back to the socket address from @hono/node-server. A
 * client can spoof the forwarded headers when it reaches the server directly,
 * which is why the per-token rule exists as well.
 */
export function clientIp(c: Context): string {
  const fly = c.req.header('fly-client-ip')?.trim();
  if (fly) return fly;
  const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  const real = c.req.header('x-real-ip')?.trim();
  if (real) return real;
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

/** A short hash of the bearer token (never keep raw tokens in memory), or undefined if none. */
export function bearerKey(c: Context): string | undefined {
  const auth = c.req.header('authorization');
  const match = auth ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  if (!match?.[1]) return undefined;
  return createHash('sha256').update(match[1]).digest('hex').slice(0, 32);
}

/** Positive integer from env, or the default. */
export function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
