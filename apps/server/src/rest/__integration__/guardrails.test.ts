/**
 * Guardrails end-to-end through REST (the same service path MCP uses): allergen, diet
 * ladder, closed restaurant, ₹2,000 high-value ack, confirmation expiry / single use /
 * stale cart, idempotent place_order, cancel window.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { loadSeedRestaurants } from '@twiggy/db';
import { isRestaurantOpenNow } from '@twiggy/domain';
import type { Allergen } from '@twiggy/schemas';
import {
  NOON,
  buildApp,
  closedRestaurantDish,
  highValueLine,
  minutesAfter,
  newUser,
  openDishForbiddenFor,
  openDishOfClass,
  openDishWithAllergen,
  safeOpenDish,
  setupTestEnv,
  twoSafeDishesSameRestaurant,
  type Client,
} from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

async function add(c: Client, dishId: string, quantity = 1, at?: Date) {
  return c.call('POST', '/cart/items', { body: { dish_id: dishId, quantity }, at });
}

describe('allergen guardrail', () => {
  it('blocks adding a dish containing a declared allergen and leaves the cart empty', async () => {
    const dish = openDishWithAllergen();
    const u = await newUser(app, { allergens: [dish.allergens[0] as Allergen] });
    const r = await add(u, dish.id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('ALLERGEN_CONFLICT');
    expect(r.body.hint).toBeTruthy();
    expect((await u.call('GET', '/cart')).body.items).toHaveLength(0);
  });

  it('marks the dish unsafe on the menu', async () => {
    const dish = openDishWithAllergen();
    const u = await newUser(app, { allergens: [dish.allergens[0] as Allergen] });
    const menu = await u.call('GET', `/restaurants/${dish.restaurantId}/menu`);
    expect(menu.status).toBe(200);
    const row = menu.body.dishes.find((d: { id: string }) => d.id === dish.id);
    expect(row.safe_for_you).toBe(false);
  });
});

describe('diet ladder', () => {
  it('veg user cannot add a non-veg dish', async () => {
    const u = await newUser(app, { diet: 'veg' });
    const r = await add(u, openDishForbiddenFor('veg').id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('DIET_CONFLICT');
  });

  it('jain user cannot add a plain veg (non-jain) dish but can add a jain dish', async () => {
    const u = await newUser(app, { diet: 'jain' });
    expect((await add(u, openDishOfClass('veg').id)).body.code).toBe('DIET_CONFLICT');
    expect((await add(u, openDishOfClass('jain').id, 1)).status).toBe(200);
  });

  it('eggetarian user can add an egg dish but not a non-veg dish', async () => {
    const u = await newUser(app, { diet: 'eggetarian' });
    expect((await add(u, openDishOfClass('nonveg').id)).body.code).toBe('DIET_CONFLICT');
    expect((await add(u, openDishOfClass('egg').id)).status).toBe(200);
  });

  it('nonveg user can add anything allergen-free', async () => {
    const u = await newUser(app, { diet: 'nonveg' });
    expect((await add(u, openDishOfClass('nonveg').id)).status).toBe(200);
  });
});

describe('closed restaurant', () => {
  it('blocks adding from a restaurant that is closed now', async () => {
    const u = await newUser(app);
    const r = await add(u, closedRestaurantDish().id);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('RESTAURANT_CLOSED');
  });

  it('blocks preview if the restaurant closed after the item was added', async () => {
    // 03:00 IST: find a restaurant open at noon but closed at 3am.
    const threeAm = new Date('2026-12-22T21:30:00.000Z');
    const r = loadSeedRestaurants().find(
      (r) =>
        isRestaurantOpenNow({ is_open: r.isOpen, open_hours: r.openHours }, NOON) &&
        !isRestaurantOpenNow({ is_open: r.isOpen, open_hours: r.openHours }, threeAm),
    );
    if (!r) return; // dataset has no such restaurant: nothing to assert
    const u = await newUser(app);
    const menu = await u.call('GET', `/restaurants/${r.id}/menu`);
    const dish = menu.body.dishes.find((d: { safe_for_you: boolean }) => d.safe_for_you);
    expect((await add(u, dish.id)).status).toBe(200);
    const p = await u.call('POST', '/orders/preview', { at: threeAm });
    expect(p.status).toBe(400);
    expect(p.body.code).toBe('RESTAURANT_CLOSED');
  });
});

describe('high-value (over ₹2,000) acknowledgement', () => {
  it('requires acknowledge_high_value=true, and a refused attempt does not consume the id', async () => {
    const { dish, quantity } = highValueLine();
    const u = await newUser(app, { budget: 10_000 });
    expect((await add(u, dish.id, quantity)).status).toBe(200);
    const p = await u.call('POST', '/orders/preview');
    expect(p.status).toBe(200);
    expect(p.body.total).toBeGreaterThan(2000);
    expect(p.body.requires_high_value_ack).toBe(true);

    const noAck = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(noAck.status).toBe(400);
    expect(noAck.body.code).toBe('HIGH_VALUE_ACK_REQUIRED');

    const falseAck = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id, acknowledge_high_value: false },
    });
    expect(falseAck.body.code).toBe('HIGH_VALUE_ACK_REQUIRED');

    const ok = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id, acknowledge_high_value: true },
    });
    expect(ok.status).toBe(201);
  });

  it('orders at or under ₹2,000 do not need the ack', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id, 1);
    const p = await u.call('POST', '/orders/preview');
    expect(p.body.requires_high_value_ack).toBe(false);
    expect(
      (await u.call('POST', '/orders', { body: { confirmation_id: p.body.confirmation_id } }))
        .status,
    ).toBe(201);
  });
});

describe('confirmation id', () => {
  it('rejects an unknown id', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id);
    const r = await u.call('POST', '/orders', { body: { confirmation_id: 'not-a-real-id' } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CONFIRMATION_INVALID');
  });

  it('expires after 5 minutes', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id);
    const p = await u.call('POST', '/orders/preview');
    const r = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
      at: minutesAfter(NOON, 6),
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CONFIRMATION_EXPIRED');
  });

  it('is still valid just inside the 5 minute window', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id);
    const p = await u.call('POST', '/orders/preview');
    const r = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
      at: minutesAfter(NOON, 4.5),
    });
    expect(r.status).toBe(201);
  });

  it('goes stale when the cart changes after preview', async () => {
    const [d1, d2] = twoSafeDishesSameRestaurant();
    const u = await newUser(app);
    await add(u, d1.id);
    const p = await u.call('POST', '/orders/preview');
    await add(u, d2.id);
    const r = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CONFIRMATION_STALE');
  });

  it('place_order is idempotent: retrying returns the same order, never a second one', async () => {
    const u = await newUser(app);
    await add(u, safeOpenDish().id);
    const p = await u.call('POST', '/orders/preview');
    const first = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    const second = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.order_id).toBe(first.body.order_id);
    const recent = await u.call('GET', '/me/recent-orders');
    expect(recent.body.orders).toHaveLength(1);
  });

  it('is single use: a consumed id cannot order a new cart', async () => {
    const [d1, d2] = twoSafeDishesSameRestaurant();
    const u = await newUser(app);
    await add(u, d1.id);
    const p = await u.call('POST', '/orders/preview');
    const first = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });

    await add(u, d2.id, 2);
    const reuse = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    // Replay of the original order, not a new one; the new cart is left untouched.
    expect(reuse.body.order_id).toBe(first.body.order_id);
    const cart = await u.call('GET', '/cart');
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.items[0].dish_id).toBe(d2.id);
    expect((await u.call('GET', '/me/recent-orders')).body.orders).toHaveLength(1);
  });

  it('preview of an empty cart is CART_EMPTY', async () => {
    const u = await newUser(app);
    const r = await u.call('POST', '/orders/preview');
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('CART_EMPTY');
  });
});

describe('cancel window', () => {
  async function place(u: Client) {
    const dish = safeOpenDish();
    await add(u, dish.id);
    const p = await u.call('POST', '/orders/preview');
    const o = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    return { orderId: o.body.order_id as string, prepMinutes: dish.prepMinutes };
  }

  it('allows cancelling right after placing', async () => {
    const u = await newUser(app);
    const { orderId } = await place(u);
    const r = await u.call('POST', `/orders/${orderId}/cancel`, {
      body: { reason: 'changed my mind' },
      at: minutesAfter(NOON, 1),
    });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('CANCELLED');
    expect((await u.call('GET', `/orders/${orderId}`)).body.status).toBe('CANCELLED');

    const again = await u.call('POST', `/orders/${orderId}/cancel`, { body: {} });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('reports when the cancel window closes, and drops it once out for delivery', async () => {
    const u = await newUser(app);
    const { orderId } = await place(u);
    const before = await u.call('GET', `/orders/${orderId}`, { at: minutesAfter(NOON, 1) });
    const until = before.body.cancellable_until as string;
    expect(typeof until).toBe('string');
    const deadline = Date.parse(until);

    const justBefore = await u.call('GET', `/orders/${orderId}`, { at: new Date(deadline - 1000) });
    expect(justBefore.body.status).toMatch(/PLACED|ACCEPTED|PREPARING/);
    expect(justBefore.body.cancellable_until).toBe(until);

    const atDeadline = await u.call('GET', `/orders/${orderId}`, { at: new Date(deadline) });
    expect(atDeadline.body.status).toBe('OUT_FOR_DELIVERY');
    expect(atDeadline.body.cancellable_until).toBeUndefined();

    const deliveredAt = Date.parse(before.body.estimated_delivery_at as string);
    const beforeDelivery = await u.call('GET', `/orders/${orderId}`, {
      at: new Date(deliveredAt - 1000),
    });
    expect(beforeDelivery.body.status).toBe('OUT_FOR_DELIVERY');
    const delivered = await u.call('GET', `/orders/${orderId}`, { at: new Date(deliveredAt) });
    expect(delivered.body.status).toBe('DELIVERED');
  });

  it('refuses with ORDER_NOT_CANCELLABLE once out for delivery', async () => {
    const u = await newUser(app);
    const { orderId, prepMinutes } = await place(u);
    const later = minutesAfter(NOON, prepMinutes + 1);
    expect((await u.call('GET', `/orders/${orderId}`, { at: later })).body.status).toMatch(
      /OUT_FOR_DELIVERY|DELIVERED/,
    );
    const r = await u.call('POST', `/orders/${orderId}/cancel`, { body: {}, at: later });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ORDER_NOT_CANCELLABLE');
  });
});

describe('per-item quantity', () => {
  it('rejects an add that would push an existing line over 20', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app, { budget: 100_000 });
    expect((await add(u, dish.id, 20)).status).toBe(200);
    const r = await add(u, dish.id, 5);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('QUANTITY_INVALID');
    const cart = await u.call('GET', '/cart');
    expect(cart.body.items[0].quantity).toBe(20);
  });

  it('allows topping a line up to exactly 20', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app, { budget: 100_000 });
    await add(u, dish.id, 15);
    expect((await add(u, dish.id, 5)).status).toBe(200);
  });

  it('rejects quantity outside 1-20 at the schema boundary', async () => {
    const u = await newUser(app);
    expect((await add(u, safeOpenDish().id, 21)).status).toBe(400);
    expect((await add(u, safeOpenDish().id, 0)).status).toBe(400);
  });
});

describe('search query', () => {
  it('matches dish names, not only restaurant name/cuisine', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app);
    const r = await u.call('GET', `/restaurants?q=${encodeURIComponent(dish.name.toLowerCase())}`);
    expect(r.status).toBe(200);
    const ids = (Array.isArray(r.body) ? r.body : r.body.restaurants).map(
      (x: { id: string }) => x.id,
    );
    expect(ids).toContain(dish.restaurantId);
  });

  it('returns nothing for a query that matches no restaurant, cuisine or dish', async () => {
    const u = await newUser(app);
    const r = await u.call('GET', '/restaurants?q=zzzz-no-such-thing');
    expect(Array.isArray(r.body) ? r.body : r.body.restaurants).toEqual([]);
  });
});

describe('track order detail', () => {
  it('includes stored items and total', async () => {
    const dish = safeOpenDish();
    const u = await newUser(app);
    await add(u, dish.id, 2);
    const p = await u.call('POST', '/orders/preview');
    const o = await u.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    const t = await u.call('GET', `/orders/${o.body.order_id}`);
    expect(t.body.restaurant_id).toBe(dish.restaurantId);
    expect(t.body.total).toBe((dish.pricePaise * 2) / 100);
    expect(t.body.items).toEqual([
      { dish_id: dish.id, name: dish.name, quantity: 2, unit_price: dish.pricePaise / 100 },
    ]);
  });
});
