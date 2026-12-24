/** GET /api/v1/me/recent-orders: last 5 orders, newest first, with restaurant name + items. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { loadSeedRestaurants } from '@twiggy/db';
import { NOON, buildApp, minutesAfter, newUser, safeOpenDish, setupTestEnv } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

describe('GET /me/recent-orders', () => {
  it('requires auth', async () => {
    expect((await app.request('/api/v1/me/recent-orders')).status).toBe(401);
  });

  it('is empty for a new user', async () => {
    const u = await newUser(app);
    const r = await u.call('GET', '/me/recent-orders');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ orders: [] });
  });

  it('returns the last 5 orders newest first with restaurant name and items', async () => {
    const dish = safeOpenDish();
    const restaurantName = loadSeedRestaurants().find((r) => r.id === dish.restaurantId)!.name;
    const u = await newUser(app);
    const placed: string[] = [];
    for (let i = 0; i < 6; i++) {
      const at = minutesAfter(NOON, i * 10);
      await u.call('POST', '/cart/items', { body: { dish_id: dish.id, quantity: 1 }, at });
      const p = await u.call('POST', '/orders/preview', { at });
      const o = await u.call('POST', '/orders', {
        body: { confirmation_id: p.body.confirmation_id },
        at,
      });
      expect(o.status).toBe(201);
      placed.push(o.body.order_id);
    }
    await u.call('POST', `/orders/${placed[5]}/cancel`, { body: {}, at: minutesAfter(NOON, 51) });

    const r = await u.call('GET', '/me/recent-orders', { at: minutesAfter(NOON, 52) });
    expect(r.status).toBe(200);
    expect(r.body.orders).toHaveLength(5);
    expect(r.body.orders.map((o: { order_id: string }) => o.order_id)).toEqual(
      placed.slice(1).reverse(),
    );

    const newest = r.body.orders[0];
    expect(newest.status).toBe('CANCELLED');
    expect(newest.restaurant_id).toBe(dish.restaurantId);
    expect(newest.restaurant_name).toBe(restaurantName);
    expect(newest.items).toEqual([
      { dish_id: dish.id, name: dish.name, quantity: 1, unit_price: dish.pricePaise / 100 },
    ]);
    expect(newest.total).toBe(dish.pricePaise / 100);
  });
});
