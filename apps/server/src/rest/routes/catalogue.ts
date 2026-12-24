import { Hono } from 'hono';
import { createRepository } from '@twiggy/db';
import { SearchRestaurantsInputSchema } from '@twiggy/schemas';
import { optionalAuth } from '../lib/auth.js';
import { resolveNow } from '../lib/clock.js';
import { ServiceError, statusForCode } from '../lib/errors.js';
import { getMenu, searchRestaurants } from '../lib/service.js';
import { DEFAULT_BUDGET_RUPEES, type AuthedUser } from '../lib/types.js';

export const catalogueRouter = new Hono();
catalogueRouter.use('*', optionalAuth);

/**
 * ASSUMPTION: docs/PLAN.md's catalogue endpoints
 * (`GET /restaurants`, `GET /restaurants/:id/menu`) don't say whether they require
 * auth. Made them work unauthenticated (browsing only) for a nicer REST experience,
 * falling back to a "no profile" principal that sees everything unfiltered — pass a
 * bearer token to get the same diet/allergen personalization MCP's `search_restaurants`
 * promises.
 */
function anonymousUser(city?: string): AuthedUser {
  return {
    userId: 'anonymous',
    diet: 'nonveg',
    allergens: [],
    city: city ?? '',
    budget: DEFAULT_BUDGET_RUPEES,
  };
}

function toBool(v: string | undefined): boolean | undefined {
  if (v == null) return undefined;
  return v === 'true' || v === '1';
}
function toNum(v: string | undefined): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

catalogueRouter.get('/', async (c) => {
  const q = c.req.query();
  const parsed = SearchRestaurantsInputSchema.safeParse({
    city: q.city || undefined,
    cuisine: q.cuisine || undefined,
    query: q.q || undefined,
    veg_only: toBool(q.veg),
    max_price: toNum(q.maxPrice),
    min_rating: toNum(q.minRating),
    max_eta_minutes: toNum(q.maxEta),
    spice: toNum(q.spice),
  });
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Invalid search params.', issues: parsed.error.issues },
      400,
    );

  const user = c.get('authedUser') ?? anonymousUser(parsed.data.city);
  const repo = createRepository();
  try {
    const restaurants = await searchRestaurants(repo, user, parsed.data, resolveNow(c));
    return c.json({ restaurants });
  } catch (err) {
    if (err instanceof ServiceError)
      return c.json(
        { code: err.code, message: err.message, hint: err.hint },
        statusForCode(err.code),
      );
    throw err;
  }
});

catalogueRouter.get('/:id/menu', async (c) => {
  const user = c.get('authedUser') ?? anonymousUser();
  const repo = createRepository();
  try {
    const result = await getMenu(repo, user, c.req.param('id'), resolveNow(c));
    return c.json(result);
  } catch (err) {
    if (err instanceof ServiceError)
      return c.json(
        { code: err.code, message: err.message, hint: err.hint },
        statusForCode(err.code),
      );
    throw err;
  }
});
