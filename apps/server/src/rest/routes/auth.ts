import { randomInt, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import argon2 from 'argon2';
import { createRepository } from '@twiggy/db';
import { AllergenSchema, DietSchema, rupeesToPaise } from '@twiggy/schemas';
import { generateOpaqueToken, hashToken } from '../lib/tokenHash.js';
import { resetCodeMail, sendMail } from '../../mail.js';

export const authRouter = new Hono();

const SignupSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8),
  diet: DietSchema.optional(),
  allergens: z.array(AllergenSchema).optional(),
  city: z.string().min(1).optional(),
  budget: z.number().int().nonnegative().optional(),
});

authRouter.post('/signup', async (c) => {
  const parsed = SignupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Invalid signup payload.', issues: parsed.error.issues },
      400,
    );

  const repo = createRepository();
  const existing = await repo.getUserByEmail(parsed.data.email);
  if (existing)
    return c.json({ code: 'INVALID_INPUT', message: 'Email is already registered.' }, 409);

  const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id });
  const user = await repo.createUser({
    email: parsed.data.email,
    passwordHash,
    createdVia: 'signup',
  });
  await repo.upsertProfile(user.id, {
    diet: parsed.data.diet ?? 'nonveg',
    allergens: parsed.data.allergens ?? [],
    city: parsed.data.city ?? '',
    address: null,
    lat: null,
    lng: null,
    defaultBudgetPaise: parsed.data.budget != null ? rupeesToPaise(parsed.data.budget) : null,
  });

  // Same opaque bearer format as /api/eval/token and POST /me/tokens — see lib/auth.ts.
  const token = generateOpaqueToken();
  await repo.createToken({
    userId: user.id,
    tokenHash: hashToken(token),
    scope: 'mcp',
    expiresAt: null,
    label: 'login',
  });
  return c.json({ token }, 201);
});

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

authRouter.post('/login', async (c) => {
  const parsed = LoginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ code: 'INVALID_INPUT', message: 'Invalid login payload.' }, 400);

  const repo = createRepository();
  const user = await repo.getUserByEmail(parsed.data.email);
  if (!user?.passwordHash)
    return c.json({ code: 'UNAUTHORIZED', message: 'Invalid email or password.' }, 401);

  const valid = await argon2.verify(user.passwordHash, parsed.data.password);
  if (!valid) return c.json({ code: 'UNAUTHORIZED', message: 'Invalid email or password.' }, 401);

  const token = generateOpaqueToken();
  await repo.createToken({
    userId: user.id,
    tokenHash: hashToken(token),
    scope: 'mcp',
    expiresAt: null,
    label: 'login',
  });
  return c.json({ token });
});

// ---------------------------------------------------------------------------
// Forgot password: email a 6-digit code, check it, then set a new password.
//   POST /auth/password/forgot  { email }                  -> 202, same reply for any email
//   POST /auth/password/verify  { email, code }            -> { reset_token }
//   POST /auth/password/reset   { reset_token, password }  -> { ok: true }
// Codes and reset tokens are stored hashed. A code expires after 10 minutes and allows 5
// guesses; at most 5 codes per account per hour. Setting the password revokes every token,
// so all browsers and connected assistants are signed out.
// ---------------------------------------------------------------------------

const CODE_MINUTES = 10;
const RESET_MINUTES = 10;
const MAX_GUESSES = 5;
const MAX_CODES_PER_HOUR = 5;

/** Salted with the user id so equal codes for different users hash differently. */
function hashCode(userId: string, code: string): string {
  return hashToken(`${userId}:${code}`);
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const ForgotSchema = z.object({ email: z.string().trim().toLowerCase().email() });

authRouter.post('/password/forgot', async (c) => {
  const parsed = ForgotSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ code: 'INVALID_INPUT', message: 'Enter a valid email address.' }, 400);

  const repo = createRepository();
  const user = await repo.getUserByEmail(parsed.data.email);
  // Eval users have no password, so there is nothing to reset.
  if (user?.passwordHash) {
    const now = Date.now();
    const recent = await repo.countPasswordResetsSince(user.id, new Date(now - 60 * 60_000));
    if (recent < MAX_CODES_PER_HOUR) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await repo.createPasswordReset({
        userId: user.id,
        codeHash: hashCode(user.id, code),
        expiresAt: new Date(now + CODE_MINUTES * 60_000),
      });
      try {
        await sendMail(resetCodeMail(user.email, code, CODE_MINUTES));
      } catch (err) {
        console.error('[auth] could not send the reset code:', err);
      }
    }
  }
  // The same answer whether or not the account exists, so this can't be used to find accounts.
  return c.json({ ok: true, message: 'If that email has an account, we sent a code to it.' }, 202);
});

const VerifySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'The code is 6 digits.'),
});

const WRONG_CODE = {
  code: 'INVALID_CODE',
  message: 'That code is wrong or has expired. Check it, or ask for a new code.',
} as const;

authRouter.post('/password/verify', async (c) => {
  const parsed = VerifySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Enter your email and the 6-digit code.' },
      400,
    );

  const repo = createRepository();
  const user = await repo.getUserByEmail(parsed.data.email);
  if (!user?.passwordHash) return c.json(WRONG_CODE, 400);
  const reset = await repo.getOpenPasswordReset(user.id);
  const now = new Date();
  if (!reset || reset.resetTokenHash || reset.expiresAt <= now) return c.json(WRONG_CODE, 400);
  // Count the guess before checking it, so parallel guesses can't get past the limit.
  const guesses = await repo.addPasswordResetAttempt(reset.id);
  if (guesses > MAX_GUESSES) return c.json(WRONG_CODE, 400);
  if (!sameHash(hashCode(user.id, parsed.data.code), reset.codeHash))
    return c.json(WRONG_CODE, 400);

  const resetToken = generateOpaqueToken();
  await repo.markPasswordResetVerified(
    reset.id,
    hashToken(resetToken),
    new Date(now.getTime() + RESET_MINUTES * 60_000),
  );
  return c.json({ reset_token: resetToken });
});

const ResetSchema = z.object({
  reset_token: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().min(8).max(200),
});

authRouter.post('/password/reset', async (c) => {
  const parsed = ResetSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Invalid reset payload.', issues: parsed.error.issues },
      400,
    );

  const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id });
  const userId = await createRepository().completePasswordReset(
    hashToken(parsed.data.reset_token),
    passwordHash,
    new Date(),
  );
  if (!userId)
    return c.json(
      {
        code: 'RESET_EXPIRED',
        message: 'This reset has expired or was already used. Ask for a new code.',
      },
      400,
    );
  return c.json({ ok: true });
});
