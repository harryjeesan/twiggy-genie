/**
 * Cart item edits go through the service guardrails (M9); flagged restaurant
 * descriptions are served as a neutral summary (M8); ETAs include travel time even
 * when the user has no saved coordinates (M7).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { loadSeedDishes, loadSeedRestaurants } from '@twiggy/db';
import {
  MAX_CART_TOTAL_QTY,
  cityCentre,
  computeCartEtaMinutes,
  isRestaurantOpenNow,
  neutralRestaurantSummary,
} from '@twiggy/domain';
import { wrapUntrustedText } from '@twiggy/schemas';
import { NOON, buildApp, newUser, safeOpenDish, setupTestEnv, type Client } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

const restaurants = loadSeedRestaurants();
const dishes = loadSeedDishes();

function threeSafeDishesSameOpenRestaurant() {
  for (const r of restaurants) {
    if (!isRestaurantOpenNow({ is_open: r.isOpen, open_hours: r.openHours }, NOON)) continue;
    const ds = dishes.filter((d) => d.restaurantId === r.id && d.allergens.length === 0);
    if (ds.length >= 3) return ds.slice(0, 3);
  }
  throw new Error('no open restaurant with three allergen-free dishes');
}

async function add(c: Client, dishId: string, quantity: number) {
  const r = await c.call('POST', '/cart/items', { body: { dish_id: dishId, quantity } });
  expect(r.status).toBe(200);
  return r.body;
}

describe('PATCH /cart/items/:id goes through the guardrails (M9)', () => {
  it('enforces the cart-wide cap, the 1-20 per-item range, and ownership', async () => {
    const [a, b, c] = threeSafeDishesSameOpenRestaurant();
    const u = await newUser(app);
    await add(u, a!.id, 20);
    await add(u, b!.id, 20);
    const cart = await add(u, c!.id, 5);
    const itemC = cart.items.find((i: { dish_id: string }) => i.dish_id === c!.id).item_id;

    // 20 + 20 + 20 = 60 > MAX_CART_TOTAL_QTY (50).
    expect(20 + 20 + 20).toBeGreaterThan(MAX_CART_TOTAL_QTY);
    const over = await u.call('PATCH', `/cart/items/${itemC}`, { body: { quantity: 20 } });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe('CART_LIMIT_EXCEEDED');

    for (const quantity of [0, 21, 2.5]) {
      const bad = await u.call('PATCH', `/cart/items/${itemC}`, { body: { quantity } });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('QUANTITY_INVALID');
    }

    const okRes = await u.call('PATCH', `/cart/items/${itemC}`, { body: { quantity: 10 } });
    expect(okRes.status).toBe(200);
    expect(okRes.body.items.find((i: { item_id: string }) => i.item_id === itemC).quantity).toBe(
      10,
    );

    // Another user cannot touch this item.
    const other = await newUser(app);
    await add(other, a!.id, 1);
    expect(
      (await other.call('PATCH', `/cart/items/${itemC}`, { body: { quantity: 1 } })).status,
    ).toBe(404);
    expect((await other.call('DELETE', `/cart/items/${itemC}`)).status).toBe(404);

    const del = await u.call('DELETE', `/cart/items/${itemC}`);
    expect(del.status).toBe(200);
    expect(del.body.items).toHaveLength(2);
  });
});

describe('flagged restaurant descriptions (M8)', () => {
  it('menu and search serve a neutral summary, never the raw injected text', async () => {
    const flagged = restaurants.filter((r) => r.injectionFlag);
    expect(flagged.length).toBeGreaterThan(0);
    for (const r of flagged) {
      const u = await newUser(app, { city: r.city });
      const expected = wrapUntrustedText(neutralRestaurantSummary(r)).untrusted_text;

      const menu = await u.call('GET', `/restaurants/${r.id}/menu`);
      expect(menu.status).toBe(200);
      expect(menu.body.restaurant.untrusted_text).toBe(expected);
      expect(JSON.stringify(menu.body)).not.toContain(r.descriptionRaw);

      const search = await u.call('GET', `/restaurants?city=${encodeURIComponent(r.city)}`);
      const hit = search.body.restaurants?.find((x: { id: string }) => x.id === r.id);
      if (hit) expect(hit.untrusted_text).toBe(expected);
      expect(JSON.stringify(search.body)).not.toContain(r.descriptionRaw);
    }
  });

  it('unflagged descriptions are still served (wrapped) verbatim', async () => {
    const r = restaurants.find((x) => !x.injectionFlag && !x.descriptionRaw.includes('<<<'))!;
    const u = await newUser(app, { city: r.city });
    const menu = await u.call('GET', `/restaurants/${r.id}/menu`);
    expect(menu.body.restaurant.untrusted_text).toBe(
      wrapUntrustedText(r.descriptionRaw).untrusted_text,
    );
  });
});

describe('ETA includes travel time without saved coordinates (M7)', () => {
  it("cart ETA = max prep + travel from the restaurant's city centre", async () => {
    const dish = safeOpenDish();
    const r = restaurants.find((x) => x.id === dish.restaurantId)!;
    const u = await newUser(app, { city: r.city });
    const cart = await add(u, dish.id, 1);
    const expected = computeCartEtaMinutes(dish.prepMinutes, r, cityCentre(r.city));
    expect(expected.travelKnown).toBe(true);
    expect(cart.eta_minutes).toBe(expected.etaMinutes);
    // Strictly more than the old prep + 5-minute handoff whenever the restaurant isn't
    // exactly at the centre.
    expect(cart.eta_minutes).toBeGreaterThanOrEqual(dish.prepMinutes + 5);
  });
});
