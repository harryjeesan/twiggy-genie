// One JSON log line per request, plus a request id and the response headers every API
// response should carry. Logs method, path (no query string), status and duration only:
// never headers, bodies or tokens, so a log line can't leak a bearer token or a profile.
import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

const REQUEST_ID = /^[\w-]{8,64}$/;

/** On by default, except under NODE_ENV=test; LOG_REQUESTS=true|false overrides either way. */
function requestLogEnabled(): boolean {
  const raw = (process.env.LOG_REQUESTS ?? '').trim().toLowerCase();
  if (raw) return !['false', '0', 'off', 'no'].includes(raw);
  return process.env.NODE_ENV !== 'test';
}

export const requestLog: MiddlewareHandler = async (c, next) => {
  const incoming = c.req.header('x-request-id');
  const rid = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
  const started = performance.now();
  let failed = false;
  try {
    await next();
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    c.header('X-Request-Id', rid);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    // Everything here is per user (carts, orders, results filtered to a profile) or a
    // one-off action, so no browser or CDN may store it. SSE streams set their own.
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');

    const path = new URL(c.req.url).pathname;
    if (requestLogEnabled() && path !== '/healthz') {
      const status = failed ? 500 : c.res.status;
      const line = {
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        msg: 'request',
        rid,
        method: c.req.method,
        path,
        status,
        ms: Math.round(performance.now() - started),
      };
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(line));
    }
  }
};
