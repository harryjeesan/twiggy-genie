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
    display_name: profile?.displayName ?? null,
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
    /** Optional name shown in the app. "" clears it; left out keeps the saved one. */
    display_name: z
      .string()
      .trim()
      .max(40, 'Name must be 40 characters or fewer.')
      .regex(
        /^[\p{L}\p{M}\p{N} .'-]*$/u,
        'Use letters, numbers, spaces, dots, dashes or apostrophes.',
      )
      .optional(),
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
    ...(parsed.data.display_name !== undefined
      ? { displayName: parsed.data.display_name || null }
      : {}),
  });

  return c.json({
    diet: profile.diet,
    allergens: profile.allergens,
    city: profile.city,
    address: profile.address,
    lat: profile.lat,
    lng: profile.lng,
    budget: profile.defaultBudgetPaise != null ? paiseToRupees(profile.defaultBudgetPaise) : null,
    display_name: profile.displayName,
  });
});

/**
 * Genie's per-browser-session chat state (transcript and confirmation-gate state), so any web
 * instance can continue a conversation. Opaque JSON to the server, scoped to the caller: one
 * user can neither read nor overwrite another's session. Not a safety boundary — the confirmation
 * id rules in packages/domain are enforced regardless of what this state says.
 */
const CHAT_SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_CHAT_STATE_BYTES = 256 * 1024;

meRouter.get('/chat-sessions/:id', async (c) => {
  const id = c.req.param('id');
  if (!CHAT_SESSION_ID.test(id))
    return c.json({ code: 'INVALID_INPUT', message: 'Bad session id.' }, 400);
  const state = await createRepository().getChatState(c.get('authedUser').userId, id);
  if (state == null) return c.json({ code: 'NOT_FOUND', message: 'No saved chat state.' }, 404);
  return c.json({ state });
});

meRouter.put('/chat-sessions/:id', async (c) => {
  const id = c.req.param('id');
  if (!CHAT_SESSION_ID.test(id))
    return c.json({ code: 'INVALID_INPUT', message: 'Bad session id.' }, 400);
  const raw = await c.req.text();
  if (raw.length > MAX_CHAT_STATE_BYTES)
    return c.json({ code: 'INVALID_INPUT', message: 'Chat state too large.' }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ code: 'INVALID_INPUT', message: 'Body must be JSON.' }, 400);
  }
  const state = (body as { state?: unknown } | null)?.state;
  if (typeof state !== 'object' || state === null)
    return c.json({ code: 'INVALID_INPUT', message: 'Body must be {"state": {...}}.' }, 400);
  const ok = await createRepository().saveChatState(c.get('authedUser').userId, id, state);
  if (!ok) return c.json({ code: 'NOT_FOUND', message: 'No such chat session.' }, 404);
  return c.body(null, 204);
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
    label: 'assistant',
  });
  return c.json({ token }, 201);
});

/**
 * The user's usable tokens, newest first: id, where it came from, when it was made, and
 * whether it is the one making this request. Never the token itself (only its hash is stored).
 */
meRouter.get('/tokens', async (c) => {
  const user = c.get('authedUser');
  const tokens = await createRepository().listActiveTokens(user.userId, new Date());
  return c.json({
    tokens: tokens.map((t) => ({
      id: t.id,
      label: t.label,
      created_at: t.createdAt.toISOString(),
      current: t.id === user.tokenId,
    })),
  });
});

/** Revokes one of the user's tokens. The token making the request can't revoke itself: log out instead. */
meRouter.delete('/tokens/:id', async (c) => {
  const user = c.get('authedUser');
  const id = c.req.param('id');
  const repo = createRepository();
  const mine = (await repo.listActiveTokens(user.userId, new Date())).find((t) => t.id === id);
  // Someone else's token, a revoked one and a made-up id all look the same: not found.
  if (!mine) return c.json({ code: 'NOT_FOUND', message: 'No such token.' }, 404);
  if (mine.id === user.tokenId) {
    return c.json(
      {
        code: 'TOKEN_IN_USE',
        message: 'This is the token this browser is using. Log out to end it.',
      },
      409,
    );
  }
  await repo.revokeToken(mine.id);
  return c.body(null, 204);
});

/** Last 5 orders (newest first) with restaurant name + items, for Genie's "your usual from X". */
meRouter.get('/recent-orders', async (c) => {
  const user = c.get('authedUser');
  return c.json(await listRecentOrders(createRepository(), user, resolveNow(c)));
});
