/**
 * Genie chat state storage (GET/PUT /api/v1/me/chat-sessions/:id): lets any web instance
 * continue a conversation, scoped to the caller.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { buildApp, newUser, setupTestEnv } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

describe('chat session state', () => {
  it('404 before anything is saved, then round-trips', async () => {
    const u = await newUser(app);
    const sid = randomUUID();
    expect((await u.call('GET', `/me/chat-sessions/${sid}`)).status).toBe(404);

    const state = { v: 1, history: [{ role: 'user', content: 'veg biryani' }] };
    expect((await u.call('PUT', `/me/chat-sessions/${sid}`, { body: { state } })).status).toBe(204);
    const got = await u.call('GET', `/me/chat-sessions/${sid}`);
    expect(got.status).toBe(200);
    expect(got.body.state).toEqual(state);
  });

  it("another user can't read or overwrite the session", async () => {
    const alice = await newUser(app);
    const bob = await newUser(app);
    const sid = randomUUID();
    await alice.call('PUT', `/me/chat-sessions/${sid}`, { body: { state: { v: 1, n: 1 } } });

    expect((await bob.call('GET', `/me/chat-sessions/${sid}`)).status).toBe(404);
    const put = await bob.call('PUT', `/me/chat-sessions/${sid}`, {
      body: { state: { v: 1, n: 2 } },
    });
    expect(put.status).toBe(404);
    expect((await alice.call('GET', `/me/chat-sessions/${sid}`)).body.state).toEqual({
      v: 1,
      n: 1,
    });
  });

  it('rejects bad ids, non-object state and oversized bodies', async () => {
    const u = await newUser(app);
    expect((await u.call('GET', '/me/chat-sessions/x')).status).toBe(400);
    const sid = randomUUID();
    expect(
      (await u.call('PUT', `/me/chat-sessions/${sid}`, { body: { state: 'nope' } })).status,
    ).toBe(400);
    const huge = { v: 1, blob: 'x'.repeat(300 * 1024) };
    expect(
      (await u.call('PUT', `/me/chat-sessions/${sid}`, { body: { state: huge } })).status,
    ).toBe(413);
  });

  it('requires a bearer token', async () => {
    const res = await app.request(`/api/v1/me/chat-sessions/${randomUUID()}`);
    expect(res.status).toBe(401);
  });
});
