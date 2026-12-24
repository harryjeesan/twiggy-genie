/**
 * Your tokens (GET/DELETE /api/v1/me/tokens): list what can act as you, revoke one, and
 * never revoke the token making the request (log out for that).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { buildApp, setupTestEnv } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

async function call(token: string, method: string, path: string, body?: unknown) {
  const r = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

async function signup(): Promise<string> {
  const r = await app.request('/api/v1/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `t-${randomUUID()}@example.com`, password: 'testpass123' }),
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { token: string }).token;
}

describe('your tokens', () => {
  it('lists login and assistant tokens, marks the current one, and revokes the other', async () => {
    const login = await signup();
    const made = await call(login, 'POST', '/me/tokens');
    expect(made.status).toBe(201);
    const assistant = made.body.token as string;

    const list = await call(login, 'GET', '/me/tokens');
    expect(list.status).toBe(200);
    const tokens = list.body.tokens as Array<{ id: string; label: string; current: boolean }>;
    expect(tokens.map((t) => t.label).sort()).toEqual(['assistant', 'login']);
    expect(tokens.filter((t) => t.current).map((t) => t.label)).toEqual(['login']);
    expect(JSON.stringify(list.body)).not.toContain(assistant);

    // The assistant token works until it is revoked from the login session.
    expect((await call(assistant, 'GET', '/cart')).status).toBe(200);
    const assistantId = tokens.find((t) => t.label === 'assistant')!.id;
    expect((await call(login, 'DELETE', `/me/tokens/${assistantId}`)).status).toBe(204);
    expect((await call(assistant, 'GET', '/cart')).status).toBe(401);
    expect((await call(login, 'GET', '/me/tokens')).body.tokens).toHaveLength(1);
    expect((await call(login, 'DELETE', `/me/tokens/${assistantId}`)).status).toBe(404);
  });

  it("refuses to revoke the token making the request, or another user's token", async () => {
    const alice = await signup();
    const bob = await signup();
    const aliceId = (await call(alice, 'GET', '/me/tokens')).body.tokens[0].id as string;

    const self = await call(alice, 'DELETE', `/me/tokens/${aliceId}`);
    expect(self.status).toBe(409);
    expect(self.body.code).toBe('TOKEN_IN_USE');

    expect((await call(bob, 'DELETE', `/me/tokens/${aliceId}`)).status).toBe(404);
    expect((await call(alice, 'GET', '/cart')).status).toBe(200);
  });
});
