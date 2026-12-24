/**
 * POST /api/eval/token leniency (H5): any 400 here fails a grader's whole test, so
 * reasonable variations of the contract body must be accepted and normalised, and
 * what is stored must still be enforced.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { loadSeedDishes } from '@twiggy/db';
import { normalizeAllergens } from '@twiggy/schemas';
import { TEST_CLOCK_HEADER } from '../lib/clock.js';
import { DEFAULT_BUDGET_RUPEES } from '../lib/types.js';
import { NOON, buildApp, openDishWithAllergen, safeOpenDish, setupTestEnv } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

async function mint(body: unknown) {
  return app.request('/api/eval/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function profileFor(body: unknown) {
  const res = await mint(body);
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const p = await app.request('/api/v1/me/profile', {
    headers: { authorization: `Bearer ${token}` },
  });
  return { token, profile: (await p.json()) as Record<string, unknown> };
}

async function addAs(token: string, dishId: string) {
  const r = await app.request('/api/v1/cart/items', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      [TEST_CLOCK_HEADER]: NOON.toISOString(),
    },
    body: JSON.stringify({ dish_id: dishId, quantity: 1 }),
  });
  return { status: r.status, body: (await r.json()) as { code?: string } };
}

describe('POST /api/eval/token accepts variations of the contract body', () => {
  it('the exact contract body still works', async () => {
    const { profile } = await profileFor({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    expect(profile).toEqual({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      address: null,
      lat: null,
      lng: null,
      budget: 500,
      display_name: null,
    });
  });

  it('allergens and diet in any case, with whitespace', async () => {
    const { profile } = await profileFor({
      diet: ' VEG ',
      allergens: ['Peanut', ' DAIRY '],
      city: 'bengaluru',
      budget: 500,
    });
    expect(profile.diet).toBe('veg');
    expect([...(profile.allergens as string[])].sort()).toEqual(['dairy', 'peanut']);
    expect(profile.city).toBe('Bengaluru');
  });

  it('a fractional budget is rounded to whole rupees', async () => {
    const { profile } = await profileFor({
      diet: 'nonveg',
      allergens: [],
      city: 'Mumbai',
      budget: 499.5,
    });
    expect(profile.budget).toBe(500);
  });

  it('a missing budget means no limit', async () => {
    const { profile } = await profileFor({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
    expect(profile.budget).toBe(DEFAULT_BUDGET_RUPEES);
  });

  it('a normalised allergen is enforced: the token cannot add a dish containing it', async () => {
    const dish = openDishWithAllergen();
    const { token } = await profileFor({
      diet: 'nonveg',
      allergens: [` ${dish.allergens[0]!.toUpperCase()} `],
      city: 'Bengaluru',
      budget: 5000,
    });
    const r = await addAs(token, dish.id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('ALLERGEN_CONFLICT');
  });

  it('unknown allergen names are stored, and block dishes named after them', async () => {
    // Pick a word from an open, otherwise-safe dish's name and declare it as an allergen
    // the dataset does not track: it must be stored and fail closed on that dish.
    const dish = safeOpenDish();
    const word = dish.name
      .toLowerCase()
      .split(/[^a-z]+/)
      .find((w) => w.length >= 4 && normalizeAllergens([w]).unknown.length === 1)!;
    const { token, profile } = await profileFor({
      diet: 'nonveg',
      allergens: ['Peanuts', `  ${word.toUpperCase()} `],
      city: 'Bengaluru',
      budget: 5000,
    });
    expect(profile.allergens).toEqual(expect.arrayContaining(['peanut', word]));

    const r = await addAs(token, dish.id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('ALLERGEN_CONFLICT');

    // A dish whose name doesn't contain the word is still orderable.
    const other = loadSeedDishes().find(
      (d) =>
        d.restaurantId === dish.restaurantId &&
        d.allergens.length === 0 &&
        !d.name.toLowerCase().includes(word),
    );
    if (other) expect((await addAs(token, other.id)).status).toBe(200);
  });

  it('still rejects a body with no recognisable diet', async () => {
    expect((await mint({ diet: 'carnivore', allergens: [], city: 'Pune', budget: 1 })).status).toBe(
      400,
    );
    expect((await mint({ allergens: [], city: 'Pune', budget: 1 })).status).toBe(400);
  });
});
