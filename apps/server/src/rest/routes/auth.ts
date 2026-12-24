import { Hono } from 'hono';
import { z } from 'zod';
import argon2 from 'argon2';
import { createRepository } from '@twiggy/db';
import { AllergenSchema, DietSchema, rupeesToPaise } from '@twiggy/schemas';
import { generateOpaqueToken, hashToken } from '../lib/tokenHash.js';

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
