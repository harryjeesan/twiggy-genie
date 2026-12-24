/**
 * Forgot password: a 6-digit code by email, then a one-time reset token that sets the
 * new password and signs out every token. Unknown emails get the same reply.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { setMailTransport, type MailMessage } from '../../mail.js';
import { buildApp, setupTestEnv } from './harness.js';

let app: Hono;
const outbox: MailMessage[] = [];

beforeAll(() => {
  setupTestEnv();
  app = buildApp();
  setMailTransport(async (m) => {
    outbox.push(m);
  });
});
afterAll(() => setMailTransport(null));
beforeEach(() => {
  outbox.length = 0;
});

async function post(path: string, body: unknown, token?: string) {
  const r = await app.request(`/api/v1${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

async function signup(password = 'old-password-1') {
  const email = `fp-${randomUUID()}@example.com`;
  const r = await post('/auth/signup', { email, password });
  expect(r.status).toBe(201);
  return { email, token: r.body.token as string };
}

function codeFrom(m: MailMessage | undefined): string {
  const code = /\b(\d{6})\b/.exec(m?.text ?? '')?.[1];
  expect(code).toBeDefined();
  return code!;
}

function wrong(code: string): string {
  return String((Number(code) + 1) % 1_000_000).padStart(6, '0');
}

describe('forgot password', () => {
  it('emails a code, swaps it for a reset token, sets the password and signs out everywhere', async () => {
    const { email, token } = await signup();

    const forgot = await post('/auth/password/forgot', { email: email.toUpperCase() });
    expect(forgot.status).toBe(202);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(email);
    const code = codeFrom(outbox[0]);

    const verify = await post('/auth/password/verify', { email, code });
    expect(verify.status).toBe(200);
    expect(verify.body.reset_token).toMatch(/^[0-9a-f]{64}$/);

    // The code can't be used twice.
    expect((await post('/auth/password/verify', { email, code })).status).toBe(400);

    const reset = await post('/auth/password/reset', {
      reset_token: verify.body.reset_token,
      password: 'new-password-2',
    });
    expect(reset.status).toBe(200);

    // Old token is revoked; old password fails; new one works.
    const me = await app.request('/api/v1/me/profile', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(401);
    expect((await post('/auth/login', { email, password: 'old-password-1' })).status).toBe(401);
    expect((await post('/auth/login', { email, password: 'new-password-2' })).status).toBe(200);

    // The reset token is single use.
    const again = await post('/auth/password/reset', {
      reset_token: verify.body.reset_token,
      password: 'another-pass-3',
    });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('RESET_EXPIRED');
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const r = await post('/auth/password/forgot', { email: `nobody-${randomUUID()}@example.com` });
    expect(r.status).toBe(202);
    expect(outbox).toHaveLength(0);
    const v = await post('/auth/password/verify', {
      email: `nobody-${randomUUID()}@example.com`,
      code: '123456',
    });
    expect(v.status).toBe(400);
    expect(v.body.code).toBe('INVALID_CODE');
  });

  it('locks the code after 5 wrong guesses, even if the right one comes next', async () => {
    const { email } = await signup();
    await post('/auth/password/forgot', { email });
    const code = codeFrom(outbox[0]);
    for (let i = 0; i < 5; i++) {
      const r = await post('/auth/password/verify', { email, code: wrong(code) });
      expect(r.status).toBe(400);
    }
    expect((await post('/auth/password/verify', { email, code })).status).toBe(400);
  });

  it('only the newest code works', async () => {
    const { email } = await signup();
    await post('/auth/password/forgot', { email });
    await post('/auth/password/forgot', { email });
    const [first, second] = outbox.map(codeFrom);
    if (first !== second)
      expect((await post('/auth/password/verify', { email, code: first })).status).toBe(400);
    expect((await post('/auth/password/verify', { email, code: second })).status).toBe(200);
  });

  it('sends at most 5 codes per hour to one account', async () => {
    const { email } = await signup();
    for (let i = 0; i < 7; i++)
      expect((await post('/auth/password/forgot', { email })).status).toBe(202);
    expect(outbox).toHaveLength(5);
  });

  it('refuses bad input', async () => {
    expect((await post('/auth/password/forgot', { email: 'not-an-email' })).status).toBe(400);
    expect(
      (await post('/auth/password/verify', { email: 'a@example.com', code: '12ab56' })).status,
    ).toBe(400);
    const short = await post('/auth/password/reset', {
      reset_token: 'a'.repeat(64),
      password: 'short',
    });
    expect(short.status).toBe(400);
    const unknown = await post('/auth/password/reset', {
      reset_token: 'a'.repeat(64),
      password: 'long-enough-1',
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('RESET_EXPIRED');
  });
});
