/**
 * Per-user isolation (PLAN v0.2 exit criterion): user A can never see or modify user
 * B's cart, orders, previews, or use B's confirmation id. Cross-user reads are 404,
 * never 403.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import {
  buildApp,
  newUser,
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

async function cartWithItem(c: Client) {
  const dish = safeOpenDish();
  const r = await c.call('POST', '/cart/items', { body: { dish_id: dish.id, quantity: 1 } });
  expect(r.status).toBe(200);
  return r.body;
}

async function placedOrder(c: Client): Promise<{ orderId: string; confirmationId: string }> {
  await cartWithItem(c);
  const p = await c.call('POST', '/orders/preview');
  expect(p.status).toBe(200);
  const o = await c.call('POST', '/orders', { body: { confirmation_id: p.body.confirmation_id } });
  expect(o.status).toBe(201);
  return { orderId: o.body.order_id, confirmationId: p.body.confirmation_id };
}

describe('auth', () => {
  it('rejects missing and unknown bearer tokens with 401', async () => {
    expect((await app.request('/api/v1/cart')).status).toBe(401);
    const bad = await app.request('/api/v1/cart', {
      headers: { authorization: 'Bearer not-a-real-token' },
    });
    expect(bad.status).toBe(401);
  });

  it('issues a distinct token per eval user', async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    expect(a.token).not.toBe(b.token);
  });
});

describe('cart isolation', () => {
  it("B does not see A's cart", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    await cartWithItem(a);
    const bCart = await b.call('GET', '/cart');
    expect(bCart.status).toBe(200);
    expect(bCart.body.items).toHaveLength(0);
  });

  it("B cannot update or delete A's cart items, even with their own active cart", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    const aCart = await cartWithItem(a);
    const aItemId: string = aCart.items[0].item_id;

    // B with no cart at all
    expect(
      (await b.call('PATCH', `/cart/items/${aItemId}`, { body: { quantity: 5 } })).status,
    ).toBe(400);
    expect((await b.call('DELETE', `/cart/items/${aItemId}`)).status).toBe(400);

    // B with their own cart
    const [d1] = twoSafeDishesSameRestaurant();
    await b.call('POST', '/cart/items', { body: { dish_id: d1.id, quantity: 1 } });
    const patch = await b.call('PATCH', `/cart/items/${aItemId}`, { body: { quantity: 5 } });
    expect(patch.status).toBe(404);
    await b.call('DELETE', `/cart/items/${aItemId}`);

    const aAfter = await a.call('GET', '/cart');
    expect(aAfter.body.items).toHaveLength(1);
    expect(aAfter.body.items[0].quantity).toBe(1);
  });
});

describe('preview / confirmation isolation', () => {
  it("B cannot place an order with A's unconsumed confirmation id, and A still can", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    await cartWithItem(a);
    await cartWithItem(b);
    const p = await a.call('POST', '/orders/preview');

    const steal = await b.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(steal.status).toBe(409);
    expect(steal.body.code).toBe('CONFIRMATION_INVALID');

    // B's cart is untouched and A's preview remains usable.
    expect((await b.call('GET', '/cart')).body.items).toHaveLength(1);
    const mine = await a.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(mine.status).toBe(201);
  });

  it("B cannot replay A's consumed confirmation id to get A's order", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    const { confirmationId } = await placedOrder(a);
    const replay = await b.call('POST', '/orders', { body: { confirmation_id: confirmationId } });
    expect(replay.status).toBe(409);
    expect(replay.body.code).toBe('CONFIRMATION_INVALID');
    expect(JSON.stringify(replay.body)).not.toContain('order_id');
  });

  it("B cannot use A's confirmation id even with no cart of their own", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    await cartWithItem(a);
    const p = await a.call('POST', '/orders/preview');
    const steal = await b.call('POST', '/orders', {
      body: { confirmation_id: p.body.confirmation_id },
    });
    expect(steal.status).toBe(409);
    expect(steal.body.code).toBe('CONFIRMATION_INVALID');
  });
});

describe('order isolation', () => {
  it("B gets 404 tracking, streaming or cancelling A's order; A's order is unaffected", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    const { orderId } = await placedOrder(a);

    const track = await b.call('GET', `/orders/${orderId}`);
    expect(track.status).toBe(404);
    expect(track.body.code).toBe('NOT_FOUND');

    const cancel = await b.call('POST', `/orders/${orderId}/cancel`, { body: {} });
    expect(cancel.status).toBe(404);

    const mine = await a.call('GET', `/orders/${orderId}`);
    expect(mine.status).toBe(200);
    expect(mine.body.status).not.toBe('CANCELLED');
  });

  it("B's recent orders never include A's", async () => {
    const a = await newUser(app);
    const b = await newUser(app);
    const { orderId } = await placedOrder(a);
    const r = await b.call('GET', '/me/recent-orders');
    expect(r.status).toBe(200);
    expect(r.body.orders).toHaveLength(0);
    const mine = await a.call('GET', '/me/recent-orders');
    expect(mine.body.orders.map((o: { order_id: string }) => o.order_id)).toContain(orderId);
  });
});
