// Bootstrap-level tests (Team 6): the eval endpoint switch, the lenient eval
// contract end to end, and the rate limiter, all via app.request().
import { Hono } from 'hono';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { rateLimiter } from './rateLimit.js';

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL; // in-memory repository

const { app } = await import('./index.js');

const ENV_KEYS = [
  'EVAL_ENDPOINT_ENABLED',
  'EVAL_ENABLED',
  'RATE_LIMIT_ENABLED',
  'RATE_LIMIT_PER_IP_PER_MIN',
  'RATE_LIMIT_PER_TOKEN_PER_MIN',
  'RATE_LIMIT_EVAL_PER_MIN',
  'RATE_LIMIT_AUTH_PER_MIN',
] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const mint = (body: unknown, path = '/api/eval/token', headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('POST /api/eval/token', () => {
  beforeAll(() => {
    delete process.env.RATE_LIMIT_ENABLED;
  });

  it('accepts the exact contract body', async () => {
    const res = await mint({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { token: string }).token).toBeTruthy();
  });

  it.each([
    [
      'capitalised allergen',
      { diet: 'veg', allergens: ['Peanut'], city: 'Bengaluru', budget: 500 },
    ],
    ['fractional budget', { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 499.5 }],
    ['missing budget', { diet: 'veg', allergens: [], city: 'Bengaluru' }],
    ['string budget', { diet: 'jain', allergens: [], city: 'pune', budget: '500' }],
    ['diet variant', { diet: 'Non-Veg', allergens: ['nuts'], city: 'Mumbai', budget: 800 }],
    ['unknown allergen', { diet: 'veg', allergens: ['mustard'], city: 'Delhi', budget: 500 }],
  ])('accepts %s', async (_label, body) => {
    expect((await mint(body)).status).toBe(201);
  });

  it('still rejects an unknown diet', async () => {
    expect((await mint({ diet: 'vegan', allergens: [], city: 'Pune', budget: 500 })).status).toBe(
      400,
    );
  });

  it('is on by default and can be switched off on both mounts', async () => {
    const body = { diet: 'veg', allergens: [], city: 'Pune', budget: 500 };
    delete process.env.EVAL_ENDPOINT_ENABLED;
    delete process.env.EVAL_ENABLED;
    expect((await mint(body)).status).toBe(201);

    process.env.EVAL_ENDPOINT_ENABLED = 'false';
    expect((await mint(body)).status).toBe(404);
    expect((await mint(body, '/api/v1/eval/token')).status).toBe(404);

    process.env.EVAL_ENDPOINT_ENABLED = 'true';
    expect((await mint(body)).status).toBe(201);
  });

  it('honours the older EVAL_ENABLED name as a fallback', async () => {
    delete process.env.EVAL_ENDPOINT_ENABLED;
    process.env.EVAL_ENABLED = 'false';
    expect((await mint({ diet: 'veg', allergens: [], city: 'Pune', budget: 500 })).status).toBe(
      404,
    );
  });
});

describe('rate limiting on the app', () => {
  it('limits /api/* per IP and answers 429 with Retry-After', async () => {
    process.env.RATE_LIMIT_ENABLED = 'true';
    process.env.RATE_LIMIT_PER_IP_PER_MIN = '3';
    const headers = { 'x-forwarded-for': '203.0.113.7' };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await app.request('/api/v1', { headers })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    const res = await app.request('/api/v1', { headers });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(((await res.json()) as { code: string }).code).toBe('RATE_LIMITED');
    // Another IP is unaffected.
    expect(
      (await app.request('/api/v1', { headers: { 'x-forwarded-for': '203.0.113.8' } })).status,
    ).toBe(200);
  });

  it('limits /mcp per bearer token across IPs', async () => {
    process.env.RATE_LIMIT_ENABLED = 'true';
    process.env.RATE_LIMIT_PER_TOKEN_PER_MIN = '2';
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await app.request('/mcp', {
        method: 'POST',
        headers: {
          authorization: 'Bearer some-token-for-limit-test',
          'x-forwarded-for': `198.51.100.${i}`,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      statuses.push(res.status);
    }
    expect(statuses[2]).toBe(429);
    expect(statuses.slice(0, 2)).not.toContain(429);
  });

  it('has a tighter bucket for minting eval tokens', async () => {
    process.env.RATE_LIMIT_ENABLED = 'true';
    process.env.RATE_LIMIT_EVAL_PER_MIN = '2';
    const headers = { 'x-forwarded-for': '192.0.2.50' };
    const body = { diet: 'veg', allergens: [], city: 'Pune', budget: 500 };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await mint(body, undefined, headers)).status);
    expect(statuses).toEqual([201, 201, 429]);
  });

  it('never limits /healthz and is off under NODE_ENV=test by default', async () => {
    process.env.RATE_LIMIT_PER_IP_PER_MIN = '1';
    delete process.env.RATE_LIMIT_ENABLED;
    const headers = { 'x-forwarded-for': '192.0.2.99' };
    for (let i = 0; i < 3; i++)
      expect((await app.request('/api/v1', { headers })).status).toBe(200);
    process.env.RATE_LIMIT_ENABLED = 'true';
    for (let i = 0; i < 3; i++)
      expect((await app.request('/healthz', { headers })).status).toBe(200);
  });
});

describe('rateLimiter()', () => {
  it('resets after the window', async () => {
    let t = 0;
    const limited = new Hono();
    limited.use(
      '*',
      rateLimiter({
        now: () => t,
        rules: [{ name: 'all', windowMs: 1000, max: () => 1, key: () => 'k' }],
      }),
    );
    limited.get('/', (c) => c.text('ok'));
    expect((await limited.request('/')).status).toBe(200);
    expect((await limited.request('/')).status).toBe(429);
    t = 1000;
    expect((await limited.request('/')).status).toBe(200);
  });

  it('skips a rule whose key is undefined', async () => {
    const limited = new Hono();
    limited.use(
      '*',
      rateLimiter({
        rules: [{ name: 'none', windowMs: 1000, max: () => 0, key: () => undefined }],
      }),
    );
    limited.get('/', (c) => c.text('ok'));
    expect((await limited.request('/')).status).toBe(200);
  });
});

describe('request log middleware', () => {
  it('adds a request id, security headers and no-store; keeps a valid incoming id', async () => {
    const res = await app.request('/api/v1/cart');
    expect(res.status).toBe(401);
    expect(res.headers.get('x-request-id')).toMatch(/^[\w-]{8,64}$/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const kept = await app.request('/healthz', { headers: { 'x-request-id': 'abc-12345' } });
    expect(kept.headers.get('x-request-id')).toBe('abc-12345');
    const replaced = await app.request('/healthz', { headers: { 'x-request-id': 'bad id!' } });
    expect(replaced.headers.get('x-request-id')).not.toBe('bad id!');
  });
});
