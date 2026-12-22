import { Hono } from 'hono';
import { z } from 'zod';
import { createRepository } from '@twiggy/db';
import { cityCentre, haversineKm } from '@twiggy/domain';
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

meRouter.get('/profile', async (c) => {
  const user = c.get('authedUser');
  const profile = await createRepository().getProfile(user.userId);
  return c.json({
    diet: user.diet,
    allergens: user.allergens,
    city: user.city,
    address: profile?.address ?? null,
    lat: profile?.lat ?? null,
    lng: profile?.lng ?? null,
    budget: user.budget,
  });
});

/** A saved delivery point must be in the profile's city, or ETAs turn into cross-country trips. */
const MAX_KM_FROM_CITY_CENTRE = 40;

const ProfileSchema = z
  .object({
    diet: DietSchema,
    allergens: z.array(z.string()),
    city: z.string().min(1),
    address: z.string().trim().max(500).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    budget: z.number().int().nonnegative().optional(),
  })
  .superRefine((p, ctx) => {
    if ((p.lat == null) !== (p.lng == null)) {
      ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Send lat and lng together.' });
      return;
    }
    if (p.lat == null || p.lng == null) return;
    const centre = cityCentre(p.city);
    if (!centre || haversineKm(centre, { lat: p.lat, lng: p.lng }) > MAX_KM_FROM_CITY_CENTRE) {
      ctx.addIssue({
        code: 'custom',
        path: ['lat'],
        message: `The delivery location must be within ${MAX_KM_FROM_CITY_CENTRE} km of ${p.city}.`,
      });
    }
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
    address: parsed.data.address || null,
    lat: parsed.data.lat ?? null,
    lng: parsed.data.lng ?? null,
    defaultBudgetPaise: parsed.data.budget != null ? rupeesToPaise(parsed.data.budget) : null,
  });

  return c.json({
    diet: profile.diet,
    allergens: profile.allergens,
    city: profile.city,
    address: profile.address,
    lat: profile.lat,
    lng: profile.lng,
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
