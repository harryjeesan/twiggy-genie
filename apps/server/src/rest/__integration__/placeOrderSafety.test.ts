/**
 * place_order safety through REST (the same service path MCP uses):
 *   - a confirmation id is bound to the cart it previewed (H1),
 *   - place re-runs allergen, diet and open-hours checks against the CURRENT profile
 *     and clock (H2),
 *   - concurrent place calls with one id create exactly one order (M3).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { loadSeedDishes, loadSeedRestaurants } from '@twiggy/db';
import { isRestaurantOpenNow } from '@twiggy/domain';
import {
  NOON,
  buildApp,
  minutesAfter,
  newUser,
  openDishOfClass,
  openDishWithAllergen,
  safeOpenDish,
  setupTestEnv,
  type Client,
} from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

async function add(c: Client, dishId: string, quantity = 1, at?: Date) {
  const r = await c.call('POST', '/cart/items', { body: { dish_id: dishId, quantity }, at });
  expect(r.status).toBe(200);
  return r;
}

async function preview(c: Client, at?: Date): Promise<string> {
  const p = await c.call('POST', '/orders/preview', { at });
  expect(p.status).toBe(200);
  return p.body.confirmation_id as string;
}

function place(c: Client, confirmationId: string, at?: Date) {
  return c.call('POST', '/orders', { body: { confirmation_id: confirmationId }, at });
}

async function orderCount(c: Client): Promise<number> {
  return (await c.call('GET', '/me/recent-orders')).body.orders.length;
}

describe('confirmation id is bound to its cart (H1)', () => {
  it('an unused id from an ordered cart cannot place a second order on a new cart with the same items', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app);
    await add(u, dish.id);
    const p1 = await preview(u);
    const p2 = await preview(u);
    expect((await place(u, p2)).status).toBe(201);

    // Same items again: the new cart has the same hash (and can have the same version).
    await add(u, dish.id);
    const r = await place(u, p1);
    expect(r.status).toBe(409);
    expect(['CONFIRMATION_STALE', 'CONFIRMATION_CONSUMED']).toContain(r.body.code);
    expect(await orderCount(u)).toBe(1);

    // A fresh preview of the new cart still works.
    expect((await place(u, await preview(u))).status).toBe(201);
    expect(await orderCount(u)).toBe(2);
  });

  it('retrying the id that placed the order returns the same order, not a new one', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app);
    await add(u, dish.id);
    const id = await preview(u);
    const first = await place(u, id);
    await add(u, dish.id);
    const retry = await place(u, id);
    expect(retry.status).toBe(201);
    expect(retry.body.order_id).toBe(first.body.order_id);
    expect(await orderCount(u)).toBe(1);
  });
});

describe('place re-runs guardrails against the current profile and clock (H2)', () => {
  it('rejects with ALLERGEN_CONFLICT when the allergen was added to the profile after preview', async () => {
    const dish = openDishWithAllergen();
    const u = await newUser(app, { diet: 'nonveg', allergens: [] });
    await add(u, dish.id);
    const id = await preview(u);

    const put = await u.call('PUT', '/me/profile', {
      body: { diet: 'nonveg', allergens: [dish.allergens[0]], city: 'Bengaluru' },
    });
    expect(put.status).toBe(200);

    const r = await place(u, id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('ALLERGEN_CONFLICT');
    expect(await orderCount(u)).toBe(0);
  });

  it('rejects with DIET_CONFLICT when the diet became stricter after preview', async () => {
    const dish = openDishOfClass('nonveg');
    const u = await newUser(app, { diet: 'nonveg', allergens: [] });
    await add(u, dish.id);
    const id = await preview(u);

    await u.call('PUT', '/me/profile', {
      body: { diet: 'veg', allergens: [], city: 'Bengaluru' },
    });
    const r = await place(u, id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('DIET_CONFLICT');
    expect(await orderCount(u)).toBe(0);
  });

  it('rejects with RESTAURANT_CLOSED when the restaurant closed between preview and place', async () => {
    // A restaurant open at NOON that closes later the same day; preview 2 minutes
    // before closing, place 1 minute after (well inside the 5-minute preview window).
    const restaurants = loadSeedRestaurants();
    const dishes = loadSeedDishes();
    let found: { dishId: string; previewAt: Date; placeAt: Date } | undefined;
    for (const r of restaurants) {
      const hours = { is_open: r.isOpen, open_hours: r.openHours };
      if (!isRestaurantOpenNow(hours, NOON)) continue;
      const dish = dishes.find((d) => d.restaurantId === r.id && d.allergens.length === 0);
      if (!dish) continue;
      for (let m = 0; m < 24 * 60; m++) {
        const previewAt = minutesAfter(NOON, m);
        const placeAt = minutesAfter(previewAt, 3);
        if (isRestaurantOpenNow(hours, previewAt) && !isRestaurantOpenNow(hours, placeAt)) {
          found = { dishId: dish.id, previewAt, placeAt };
          break;
        }
      }
      if (found) break;
    }
    expect(found).toBeDefined();
    const { dishId, previewAt, placeAt } = found!;

    const u = await newUser(app);
    await add(u, dishId, 1, previewAt);
    const id = await preview(u, previewAt);
    const r = await place(u, id, placeAt);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('RESTAURANT_CLOSED');
    expect(await orderCount(u)).toBe(0);
  });
});

describe('concurrent place_order (M3)', () => {
  it('five simultaneous calls with one id all succeed with the same single order', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id);
    const id = await preview(u);
    const results = await Promise.all(Array.from({ length: 5 }, () => place(u, id)));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.order_id)).size).toBe(1);
    expect(await orderCount(u)).toBe(1);
  });
});
