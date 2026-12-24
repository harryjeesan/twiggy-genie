/**
 * Shared harness for the REST integration suites: a Hono app mounted exactly like
 * apps/server/src/index.ts (restApp at /api/v1, evalApp at /api/eval), driven through
 * app.request() against the in-memory repository, with a fixed test clock.
 *
 * Fixtures are picked from the seeded dataset at runtime by property (open at the test
 * clock, has an allergen, diet class, price) rather than hard-coded ids, so the tests
 * stay valid if data/ changes. Restaurant descriptions are never read here.
 */
import { Hono } from 'hono';
import {
  loadSeedDishes,
  loadSeedRestaurants,
  resetRepositoryForTesting,
  type SeedDish,
  type SeedRestaurant,
} from '@twiggy/db';
import { isRestaurantOpenNow } from '@twiggy/domain';
import { isDishAllowedForDiet, type Allergen, type Diet } from '@twiggy/schemas';
import { evalApp, restApp } from '../index.js';
import { TEST_CLOCK_HEADER } from '../lib/clock.js';

/** 12:00 IST on a weekday: most seeded restaurants are open. */
export const NOON = new Date('2026-12-22T06:30:00.000Z');

export function setupTestEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.TEST_MODE = 'true';
  delete process.env.DATABASE_URL;
  delete process.env.SIM_SPEED;
  resetRepositoryForTesting();
}

export function buildApp(): Hono {
  const app = new Hono();
  app.route('/api/v1', restApp);
  app.route('/api/eval', evalApp);
  return app;
}

export interface Client {
  token: string;
  call(
    method: string,
    path: string,
    opts?: { body?: unknown; at?: Date },
  ): Promise<{ status: number; body: any }>;
}

export async function newUser(
  app: Hono,
  profile: { diet?: Diet; allergens?: Allergen[]; city?: string; budget?: number } = {},
): Promise<Client> {
  const res = await app.request('/api/eval/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      diet: profile.diet ?? 'nonveg',
      allergens: profile.allergens ?? [],
      city: profile.city ?? 'Bengaluru',
      budget: profile.budget ?? 5000,
    }),
  });
  if (res.status !== 201) throw new Error(`eval token failed: ${res.status} ${await res.text()}`);
  const { token } = (await res.json()) as { token: string };
  return {
    token,
    async call(method, path, opts = {}) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        [TEST_CLOCK_HEADER]: (opts.at ?? NOON).toISOString(),
      };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      const r = await app.request(`/api/v1${path}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    },
  };
}

// --- dataset fixtures --------------------------------------------------------

const restaurants = loadSeedRestaurants();
const dishes = loadSeedDishes();
const restaurantById = new Map(restaurants.map((r) => [r.id, r]));

function isOpenAt(r: SeedRestaurant, at: Date): boolean {
  return isRestaurantOpenNow({ is_open: r.isOpen, open_hours: r.openHours }, at);
}

function dishesWhere(pred: (d: SeedDish, r: SeedRestaurant) => boolean): SeedDish[] {
  return dishes.filter((d) => {
    const r = restaurantById.get(d.restaurantId);
    return r !== undefined && pred(d, r);
  });
}

function first<T>(xs: T[], what: string): T {
  if (xs.length === 0) throw new Error(`no dataset fixture for: ${what}`);
  return xs[0]!;
}

/** Allergen-free dish at a restaurant open at NOON. */
export function safeOpenDish(at: Date = NOON): SeedDish {
  return first(
    dishesWhere((d, r) => isOpenAt(r, at) && d.allergens.length === 0),
    'safe open dish',
  );
}

/** Two distinct safe dishes from the same open restaurant. */
export function twoSafeDishesSameRestaurant(): [SeedDish, SeedDish] {
  for (const r of restaurants) {
    if (!isOpenAt(r, NOON)) continue;
    const ds = dishes.filter((d) => d.restaurantId === r.id && d.allergens.length === 0);
    if (ds.length >= 2) return [ds[0]!, ds[1]!];
  }
  throw new Error('no restaurant with two safe dishes');
}

export function openDishWithAllergen(): SeedDish {
  return first(
    dishesWhere((d, r) => isOpenAt(r, NOON) && d.allergens.length > 0),
    'open dish with allergen',
  );
}

/** Open, allergen-free dish that the given diet must NOT be able to order. */
export function openDishForbiddenFor(diet: Diet): SeedDish {
  return first(
    dishesWhere(
      (d, r) =>
        isOpenAt(r, NOON) && d.allergens.length === 0 && !isDishAllowedForDiet(d.dietClass, diet),
    ),
    `dish forbidden for ${diet}`,
  );
}

/** Open-restaurant dish of an exact diet class (may carry allergens; use with allergen-free users). */
export function openDishOfClass(dietClass: SeedDish['dietClass']): SeedDish {
  return first(
    dishesWhere((d, r) => isOpenAt(r, NOON) && d.dietClass === dietClass),
    `dish class ${dietClass}`,
  );
}

/** Allergen-free dish at a restaurant that is closed at NOON. */
export function closedRestaurantDish(): SeedDish {
  return first(
    dishesWhere((d, r) => !isOpenAt(r, NOON) && d.allergens.length === 0),
    'closed restaurant dish',
  );
}

/** Safe open dish + quantity (<= 20) whose total exceeds ₹2,000. */
export function highValueLine(): { dish: SeedDish; quantity: number } {
  const d = first(
    dishesWhere(
      (d, r) =>
        isOpenAt(r, NOON) && d.allergens.length === 0 && Math.ceil(200_100 / d.pricePaise) <= 20,
    ),
    'high value dish',
  );
  return { dish: d, quantity: Math.ceil(200_100 / d.pricePaise) };
}

export function minutesAfter(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}
