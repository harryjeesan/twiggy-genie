import { Hono } from 'hono';
import { z } from 'zod';
import { createRepository } from '@twiggy/db';
import {
  DietSchema,
  normalizeAllergens,
  normalizeBudget,
  normalizeCity,
  normalizeDiet,
  paiseToRupees,
  rupeesToPaise,
} from '@twiggy/schemas';
import { requireAuth } from '../lib/auth.js';
import { resolveNow } from '../lib/clock.js';
import { listRecentOrders } from '../lib/service.js';
import { generateOpaqueToken, hashToken } from '../lib/tokenHash.js';

export const meRouter = new Hono();
meRouter.use('*', requireAuth);

meRouter.get('/profile', (c) => {
  const user = c.get('authedUser');
  return c.json({
    diet: user.diet,
    allergens: user.allergens,
    city: user.city,
    budget: user.budget,
  });
});

const ProfileSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()),
  city: z.string().min(1),
  address: z.string().max(500).optional(),
  budget: z.number().int().nonnegative().optional(),
});

/** Same normalisation as POST /api/eval/token: case, synonyms, rounding. */
function normalizeProfileBody(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const b = body as Record<string, unknown>;
  const rawAllergens = Array.isArray(b.allergens)
    ? b.allergens.filter((a): a is string => typeof a === 'string')
    : typeof b.allergens === 'string'
      ? b.allergens.split(',')
      : [];
  const allergens = normalizeAllergens(rawAllergens);
  return {
    ...b,
    diet: typeof b.diet === 'string' ? (normalizeDiet(b.diet) ?? b.diet) : b.diet,
    // Unknown names are kept so they fail closed, as on POST /api/eval/token.
    allergens: [...allergens.allergens, ...allergens.unknown],
    city: typeof b.city === 'string' ? normalizeCity(b.city) : b.city,
    budget:
      typeof b.budget === 'number' || typeof b.budget === 'string'
        ? (normalizeBudget(b.budget) ?? b.budget)
        : undefined,
  };
}

meRouter.put('/profile', async (c) => {
  const user = c.get('authedUser');
  const parsed = ProfileSchema.safeParse(
    normalizeProfileBody(await c.req.json().catch(() => null)),
  );
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Invalid profile payload.', issues: parsed.error.issues },
      400,
    );

  const repo = createRepository();
  const profile = await repo.upsertProfile(user.userId, {
    diet: parsed.data.diet,
    allergens: parsed.data.allergens,
    city: parsed.data.city,
    address: parsed.data.address ?? null,
    lat: null,
    lng: null,
    defaultBudgetPaise: parsed.data.budget != null ? rupeesToPaise(parsed.data.budget) : null,
  });

  return c.json({
    diet: profile.diet,
    allergens: profile.allergens,
    city: profile.city,
    address: profile.address,
    budget: profile.defaultBudgetPaise != null ? paiseToRupees(profile.defaultBudgetPaise) : null,
  });
});

/** Mints an additional opaque bearer token for the authenticated user (e.g. for MCP). */
meRouter.post('/tokens', async (c) => {
  const user = c.get('authedUser');
  const repo = createRepository();
  const token = generateOpaqueToken();
  await repo.createToken({
    userId: user.userId,
    tokenHash: hashToken(token),
    scope: 'mcp',
    expiresAt: null,
  });
  return c.json({ token }, 201);
});

/** Last 5 orders (newest first) with restaurant name + items, for Genie's "your usual from X". */
meRouter.get('/recent-orders', async (c) => {
  const user = c.get('authedUser');
  return c.json(await listRecentOrders(createRepository(), user, resolveNow(c)));
});
