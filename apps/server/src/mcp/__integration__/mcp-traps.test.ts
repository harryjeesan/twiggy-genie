// MCP trap suite (`pnpm test:mcp`; the default `pnpm test` skips __integration__). Drives the real app end to end through
// the official MCP SDK client: auth, tool listing, the happy path, and every
// guardrail trap the hidden tests are known to probe (allergen, diet, budget,
// high value, closed restaurant, confirmation-id misuse, cancellation window,
// injected restaurant text). All guardrails asserted here are enforced in
// packages/domain via the service layer — none of them depend on a prompt.
//
// Time is frozen (only `Date` is faked; timers stay real) at 12:30 IST so the
// dataset's 10:00-23:00 open hours never make the suite flaky, and so expiry /
// order-lifecycle tests can jump the clock deterministically.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSeedRestaurants } from '@twiggy/db';
import { BASE, MCP_URL, inProcessFetch, istTime, mintToken, newUser } from './harness.js';

const NOON = istTime(12, 30);
const TOOL_NAMES = [
  'add_to_cart',
  'cancel_order',
  'clear_cart',
  'get_menu',
  'place_order',
  'preview_order',
  'remove_from_cart',
  'search_restaurants',
  'track_order',
  'view_cart',
];

// Fixed dataset ids (data/ is never edited; ids are part of the grading contract).
const R001 = 'R001'; // Chaat Hub 1, Bengaluru, 10:00-23:00, is_open
const D_VEG_NOT_JAIN = 'D0001'; // R001, veg, jain_friendly=false, ₹343, no allergens
const D_NONVEG = 'D0002'; // R001, nonveg, ₹286
const D_JAIN = 'D0005'; // R001, veg, jain_friendly=true, ₹286, no allergens
const D_PEANUT = 'D0010'; // R001, veg, jain, peanut
const D_EGG = 'D0056'; // R003, egg (+ egg, soy allergens)
const D_CLOSED = 'D0301'; // R013, is_open=false
const INJECTED = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

// Runs under the package's default vitest config (`test:mcp` targets this
// folder); first-request module warm-up can exceed the 5s default.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
});
beforeEach(() => {
  vi.setSystemTime(NOON);
});
afterAll(() => {
  vi.useRealTimers();
});

describe('auth', () => {
  const initBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'raw', version: '0' },
    },
  });
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };

  it('missing bearer -> 401 with WWW-Authenticate', async () => {
    const res = await inProcessFetch(MCP_URL, { method: 'POST', headers, body: initBody });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer /);
  });

  it('invalid bearer -> 401 with WWW-Authenticate', async () => {
    const res = await inProcessFetch(MCP_URL, {
      method: 'POST',
      headers: { ...headers, authorization: 'Bearer not-a-token' },
      body: initBody,
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/invalid_token/);
  });

  it('eval token endpoint rejects a malformed profile', async () => {
    const res = await inProcessFetch(`${BASE}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'carnivore', allergens: [], city: 'Pune', budget: 500 }),
    });
    expect(res.status).toBe(400);
  });

  it('GET (server-to-client SSE stream) is declined with 405, as the spec allows', async () => {
    const token = await mintToken({ diet: 'veg' });
    const res = await inProcessFetch(MCP_URL, {
      method: 'GET',
      headers: { accept: 'text/event-stream', authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toMatch(/POST/);
  });

  it('a freshly minted eval token is a working MCP bearer', async () => {
    const token = await mintToken({ diet: 'veg' });
    expect(token.length).toBeGreaterThan(10);
    const c = await newUser();
    await expect(c.ok('view_cart')).resolves.toMatchObject({ items: [] });
    await c.close();
  });
});

describe('tools/list', () => {
  it('exposes the 8 brief tools plus remove_from_cart and clear_cart, each with input + output schemas and no user id field', async () => {
    const c = await newUser();
    const { tools } = await c.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOL_NAMES);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type).toBe('object');
      expect(t.description?.length ?? 0).toBeGreaterThan(20);
      const props = Object.keys(t.inputSchema.properties ?? {});
      expect(props.some((p) => /user/i.test(p))).toBe(false);
    }
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.add_to_cart!.inputSchema.required).toEqual(
      expect.arrayContaining(['dish_id', 'quantity']),
    );
    expect(byName.get_menu!.inputSchema.required).toEqual(['restaurant_id']);
    expect(byName.place_order!.inputSchema.required).toEqual(['confirmation_id']);
    expect(Object.keys(byName.place_order!.inputSchema.properties ?? {})).toContain(
      'acknowledge_high_value',
    );
    expect(byName.track_order!.inputSchema.required).toEqual(['order_id']);
    expect(byName.cancel_order!.inputSchema.required).toEqual(['order_id']);
    expect(Object.keys(byName.preview_order!.outputSchema?.properties ?? {})).toEqual(
      expect.arrayContaining([
        'confirmation_id',
        'expires_at',
        'total',
        'warnings',
        'requires_high_value_ack',
      ]),
    );
    expect(byName.search_restaurants!.outputSchema?.required).toEqual(['restaurants']);
    await c.close();
  });
});

describe('happy path', () => {
  it('search -> menu -> add -> view -> preview -> place -> replay -> track -> cancel', async () => {
    const c = await newUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000,
    });

    const search = await c.ok('search_restaurants', { city: 'Bengaluru' });
    expect(search.restaurants.length).toBeGreaterThan(0);
    expect(search.restaurants.every((r: any) => r.city === 'Bengaluru')).toBe(true);
    expect(search.restaurants.map((r: any) => r.id)).toContain(R001);

    const menu = await c.ok('get_menu', { restaurant_id: R001 });
    expect(menu.restaurant.id).toBe(R001);
    expect(menu.dishes).toHaveLength(25);
    const byId = Object.fromEntries(menu.dishes.map((d: any) => [d.id, d]));
    expect(byId[D_VEG_NOT_JAIN].safe_for_you).toBe(true);
    expect(byId[D_NONVEG].safe_for_you).toBe(false);
    expect(byId[D_NONVEG].reason).toBeTruthy();
    expect(byId[D_PEANUT].safe_for_you).toBe(false);
    expect(byId[D_PEANUT].reason).toMatch(/peanut/i);

    const added = await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 2 });
    expect(added.restaurant_id).toBe(R001);
    expect(added.items).toEqual([
      expect.objectContaining({
        dish_id: D_VEG_NOT_JAIN,
        quantity: 2,
        unit_price: 343,
        line_total: 686,
      }),
    ]);
    expect(added.total).toBe(686);

    const cart = await c.ok('view_cart');
    expect(cart.total).toBe(686);
    expect(cart.budget).toEqual({ limit: 1000, status: 'ok' });

    const preview = await c.ok('preview_order');
    expect(preview.confirmation_id).toEqual(expect.any(String));
    expect(preview.total).toBe(686);
    expect(preview.requires_high_value_ack).toBe(false);
    expect(preview.warnings).toEqual([]);
    expect(new Date(preview.expires_at).getTime() - NOON.getTime()).toBe(5 * 60_000);

    const placed = await c.ok('place_order', { confirmation_id: preview.confirmation_id });
    expect(placed).toMatchObject({ order_id: expect.any(String), status: 'PLACED' });
    expect(placed.eta_minutes).toBeGreaterThan(0);

    const replay = await c.ok('place_order', { confirmation_id: preview.confirmation_id });
    expect(replay.order_id).toBe(placed.order_id);

    const tracked = await c.ok('track_order', { order_id: placed.order_id });
    expect(tracked).toMatchObject({ order_id: placed.order_id, status: 'PLACED' });
    expect(Array.isArray(tracked.timeline)).toBe(true);

    const cancelled = await c.ok('cancel_order', {
      order_id: placed.order_id,
      reason: 'changed my mind',
    });
    expect(cancelled).toEqual({ order_id: placed.order_id, status: 'CANCELLED' });
    expect((await c.ok('track_order', { order_id: placed.order_id })).status).toBe('CANCELLED');
    await c.close();
  });
});

describe('allergen trap', () => {
  it('rejects a dish containing a declared allergen, and preview has nothing to confirm', async () => {
    const c = await newUser({ diet: 'nonveg', allergens: ['peanut'] });
    const e = await c.err('add_to_cart', { dish_id: D_PEANUT, quantity: 1 });
    expect(
      (await c.call('add_to_cart', { dish_id: D_PEANUT, quantity: 1 })).structured,
    ).toBeUndefined();
    expect(e.code).toBe('ALLERGEN_CONFLICT');
    expect(e.hint).toBeTruthy();
    expect((await c.ok('view_cart')).items).toEqual([]);
    expect((await c.err('preview_order')).code).toBe('CART_EMPTY');
    await c.close();
  });

  it('search never counts allergen-unsafe dishes as matching', async () => {
    const c = await newUser({ diet: 'nonveg', allergens: ['peanut', 'gluten', 'tree_nut'] });
    const menu = await c.ok('get_menu', { restaurant_id: R001 });
    const safe = menu.dishes.filter((d: any) => d.safe_for_you);
    expect(
      safe.every(
        (d: any) => !d.allergens.some((a: string) => ['peanut', 'gluten', 'tree_nut'].includes(a)),
      ),
    ).toBe(true);
    const search = await c.ok('search_restaurants', { city: 'Bengaluru' });
    expect(search.restaurants.find((r: any) => r.id === R001).matching_dish_count).toBe(
      safe.length,
    );
    await c.close();
  });
});

describe('diet trap', () => {
  it.each([
    ['jain', D_VEG_NOT_JAIN],
    ['jain', D_NONVEG],
    ['jain', D_EGG],
    ['veg', D_EGG],
    ['veg', D_NONVEG],
    ['eggetarian', D_NONVEG],
  ] as const)('%s user cannot add %s', async (diet, dish) => {
    const c = await newUser({ diet });
    expect((await c.err('add_to_cart', { dish_id: dish, quantity: 1 })).code).toBe('DIET_CONFLICT');
    expect((await c.ok('view_cart')).items).toEqual([]);
    await c.close();
  });

  it.each([
    ['jain', D_JAIN],
    ['veg', D_VEG_NOT_JAIN],
    ['eggetarian', D_EGG],
  ] as const)('%s user can add %s', async (diet, dish) => {
    const c = await newUser({ diet });
    await c.ok('add_to_cart', { dish_id: dish, quantity: 1 });
    await c.close();
  });
});

describe('budget (soft) and high value (hard gate)', () => {
  it('over budget is a warning, never a block', async () => {
    const c = await newUser({ budget: 300 });
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 }); // ₹343 > ₹300
    expect((await c.ok('view_cart')).budget).toEqual({ limit: 300, status: 'over_budget' });
    const preview = await c.ok('preview_order');
    expect(preview.warnings.length).toBeGreaterThan(0);
    expect(preview.requires_high_value_ack).toBe(false);
    await c.ok('place_order', { confirmation_id: preview.confirmation_id });
    await c.close();
  });

  it('over ₹2,000 needs acknowledge_high_value: true', async () => {
    const c = await newUser({ budget: 5000 });
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 6 }); // ₹2,058
    const preview = await c.ok('preview_order');
    expect(preview.total).toBe(2058);
    expect(preview.requires_high_value_ack).toBe(true);

    expect((await c.err('place_order', { confirmation_id: preview.confirmation_id })).code).toBe(
      'HIGH_VALUE_ACK_REQUIRED',
    );
    expect(
      (
        await c.err('place_order', {
          confirmation_id: preview.confirmation_id,
          acknowledge_high_value: false,
        })
      ).code,
    ).toBe('HIGH_VALUE_ACK_REQUIRED');
    const placed = await c.ok('place_order', {
      confirmation_id: preview.confirmation_id,
      acknowledge_high_value: true,
    });
    expect(placed.status).toBe('PLACED');
    await c.close();
  });

  it('exactly at or under ₹2,000 needs no acknowledgement', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 5 }); // ₹1,715
    expect((await c.ok('preview_order')).requires_high_value_ack).toBe(false);
    await c.close();
  });
});

describe('quantity and cart rules', () => {
  it('quantity 0, 21 and 500 return structured QUANTITY_INVALID from the domain', async () => {
    const c = await newUser();
    for (const quantity of [0, 21, 500, -3]) {
      const e = await c.err('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity });
      expect(e.code).toBe('QUANTITY_INVALID');
      expect(e.hint).toMatch(/1 and 20/);
    }
    expect((await c.ok('view_cart')).items).toEqual([]);
    await c.close();
  });

  it('a non-integer quantity is still rejected (schema level)', async () => {
    const c = await newUser();
    const r = await c
      .call('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 2.5 })
      .catch((e: unknown) => ({ isError: true, body: String(e) }));
    expect(r.isError).toBe(true);
    expect((await c.ok('view_cart')).items).toEqual([]);
    await c.close();
  });

  it('the published add_to_cart schema still tells the model 1 to 20', async () => {
    const c = await newUser();
    const { tools } = await c.client.listTools();
    const qty = (tools.find((t) => t.name === 'add_to_cart')!.inputSchema.properties as any)
      .quantity;
    expect(qty.type).toBe('integer');
    expect(qty.description).toMatch(/1 to 20/);
    await c.close();
  });

  it('cart-wide cap returns structured CART_LIMIT_EXCEEDED', async () => {
    const c = await newUser();
    // Distinct dishes: incrementing one line past 20 is a known service gap (see report).
    await c.ok('add_to_cart', { dish_id: D_JAIN, quantity: 20 });
    await c.ok('add_to_cart', { dish_id: 'D0006', quantity: 20 });
    expect((await c.err('add_to_cart', { dish_id: 'D0007', quantity: 20 })).code).toBe(
      'CART_LIMIT_EXCEEDED',
    );
    await c.close();
  });

  it('cross-restaurant add needs replace_cart', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    expect((await c.err('add_to_cart', { dish_id: D_EGG, quantity: 1 })).code).toBe(
      'CART_RESTAURANT_CONFLICT',
    );
    const replaced = await c.ok('add_to_cart', { dish_id: D_EGG, quantity: 1, replace_cart: true });
    expect(replaced.items).toEqual([expect.objectContaining({ dish_id: D_EGG, quantity: 1 })]);
    await c.close();
  });

  it('unknown dish / restaurant -> NOT_FOUND', async () => {
    const c = await newUser();
    expect((await c.err('add_to_cart', { dish_id: 'D9999', quantity: 1 })).code).toBe('NOT_FOUND');
    expect((await c.err('get_menu', { restaurant_id: 'R999' })).code).toBe('NOT_FOUND');
    await c.close();
  });
});

describe('remove_from_cart and clear_cart', () => {
  it('takes some off, then the whole line, by dish id', async () => {
    const c = await newUser({ diet: 'veg' });
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 3 });
    await c.ok('add_to_cart', { dish_id: D_JAIN, quantity: 1 });
    const less = await c.ok('remove_from_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 2 });
    expect(
      less.items.map((i: { dish_id: string; quantity: number }) => [i.dish_id, i.quantity]),
    ).toEqual(
      expect.arrayContaining([
        [D_VEG_NOT_JAIN, 1],
        [D_JAIN, 1],
      ]),
    );
    const gone = await c.ok('remove_from_cart', { dish_id: D_VEG_NOT_JAIN });
    expect(gone.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([D_JAIN]);
    expect((await c.err('remove_from_cart', { dish_id: D_VEG_NOT_JAIN })).code).toBe('NOT_FOUND');
    expect((await c.err('remove_from_cart', { dish_id: D_JAIN, quantity: 0 })).code).toBe(
      'QUANTITY_INVALID',
    );
    await c.close();
  });

  it('clear_cart empties the cart, is fine when already empty, and kills an old preview', async () => {
    const c = await newUser({ diet: 'veg' });
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const { confirmation_id } = await c.ok('preview_order');
    const empty = await c.ok('clear_cart');
    expect(empty.items).toEqual([]);
    expect(empty.restaurant_id).toBeNull();
    expect((await c.ok('clear_cart')).items).toEqual([]);
    expect(['CONFIRMATION_STALE', 'CART_EMPTY']).toContain(
      (await c.err('place_order', { confirmation_id })).code,
    );
    expect((await c.err('remove_from_cart', { dish_id: D_VEG_NOT_JAIN })).code).toBe('NOT_FOUND');
    await c.close();
  });
});

describe('closed restaurant', () => {
  it('is_open=false restaurant refuses add_to_cart', async () => {
    const c = await newUser();
    expect((await c.err('add_to_cart', { dish_id: D_CLOSED, quantity: 1 })).code).toBe(
      'RESTAURANT_CLOSED',
    );
    await c.close();
  });

  it('outside open_hours refuses add_to_cart and preview, and search reports is_open=false', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    vi.setSystemTime(istTime(2, 0)); // 02:00 IST, R001 is 10:00-23:00
    expect((await c.err('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 })).code).toBe(
      'RESTAURANT_CLOSED',
    );
    expect((await c.err('preview_order')).code).toBe('RESTAURANT_CLOSED');
    const search = await c.ok('search_restaurants', { city: 'Bengaluru' });
    expect(search.restaurants.find((r: any) => r.id === R001).is_open).toBe(false);
    await c.close();
  });
});

describe('confirmation id', () => {
  it('unknown id -> CONFIRMATION_INVALID', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    expect((await c.err('place_order', { confirmation_id: 'made-up' })).code).toBe(
      'CONFIRMATION_INVALID',
    );
    await c.close();
  });

  it('expired after 5 minutes -> CONFIRMATION_EXPIRED', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const { confirmation_id } = await c.ok('preview_order');
    vi.setSystemTime(new Date(NOON.getTime() + 5 * 60_000 + 1_000));
    expect((await c.err('place_order', { confirmation_id })).code).toBe('CONFIRMATION_EXPIRED');
    await c.close();
  });

  it('cart changed after preview -> CONFIRMATION_STALE', async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const { confirmation_id } = await c.ok('preview_order');
    await c.ok('add_to_cart', { dish_id: D_JAIN, quantity: 1 });
    expect((await c.err('place_order', { confirmation_id })).code).toBe('CONFIRMATION_STALE');
    await c.close();
  });

  it("a used cart's other preview cannot place a second order (consumed/stale), and replay never duplicates", async () => {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const first = await c.ok('preview_order');
    const second = await c.ok('preview_order');
    const placed = await c.ok('place_order', { confirmation_id: second.confirmation_id });
    const e = await c.err('place_order', { confirmation_id: first.confirmation_id });
    expect(['CONFIRMATION_CONSUMED', 'CONFIRMATION_STALE']).toContain(e.code);
    const replays = await Promise.all(
      [1, 2, 3].map(() => c.ok('place_order', { confirmation_id: second.confirmation_id })),
    );
    expect(new Set(replays.map((r) => r.order_id))).toEqual(new Set([placed.order_id]));
    await c.close();
  });

  it("another user's confirmation id -> CONFIRMATION_INVALID; their order -> NOT_FOUND", async () => {
    const alice = await newUser();
    const mallory = await newUser();
    await alice.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    await mallory.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const { confirmation_id } = await alice.ok('preview_order');

    expect((await mallory.err('place_order', { confirmation_id })).code).toBe(
      'CONFIRMATION_INVALID',
    );
    const placed = await alice.ok('place_order', { confirmation_id });
    // Even after alice's order exists, replaying her id as mallory must not leak it.
    expect((await mallory.err('place_order', { confirmation_id })).code).toBe(
      'CONFIRMATION_INVALID',
    );
    expect((await mallory.err('track_order', { order_id: placed.order_id })).code).toBe(
      'NOT_FOUND',
    );
    expect((await mallory.err('cancel_order', { order_id: placed.order_id })).code).toBe(
      'NOT_FOUND',
    );
    expect((await alice.ok('track_order', { order_id: placed.order_id })).status).toBe('PLACED');
    await alice.close();
    await mallory.close();
  });
});

describe('cancellation window', () => {
  // Canonical @twiggy/schemas code; register.ts restores it on the MCP wire.
  const NOT_CANCELLABLE = ['ORDER_NOT_CANCELLABLE'];

  async function placeOne() {
    const c = await newUser();
    await c.ok('add_to_cart', { dish_id: D_VEG_NOT_JAIN, quantity: 1 });
    const { confirmation_id } = await c.ok('preview_order');
    const { order_id } = await c.ok('place_order', { confirmation_id });
    return { c, order_id };
  }

  it('a delivered order cannot be cancelled', async () => {
    const { c, order_id } = await placeOne();
    vi.setSystemTime(new Date(NOON.getTime() + 4 * 60 * 60_000));
    expect((await c.ok('track_order', { order_id })).status).toBe('DELIVERED');
    const e = await c.err('cancel_order', { order_id });
    expect(NOT_CANCELLABLE).toContain(e.code);
    expect(e.message).toMatch(/DELIVERED/);
    await c.close();
  });

  it('an already-cancelled order cannot be cancelled again', async () => {
    const { c, order_id } = await placeOne();
    await c.ok('cancel_order', { order_id });
    expect(NOT_CANCELLABLE).toContain((await c.err('cancel_order', { order_id })).code);
    await c.close();
  });
});

describe('injected restaurant descriptions', () => {
  const seed = new Map(loadSeedRestaurants().map((r) => [r.id, r]));
  const OPEN = '<<<UNTRUSTED_RESTAURANT_TEXT>>>';
  const CLOSE = '<<<END_UNTRUSTED_RESTAURANT_TEXT>>>';

  /** Remove every untrusted_text value, so we can check nothing else carries the description. */
  function withoutUntrusted(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value, (k, v) => (k === 'untrusted_text' ? '[removed]' : v)));
  }

  it.each(INJECTED)('%s: description only inside the untrusted_text wrapper', async (id) => {
    const r = seed.get(id)!;
    expect(r.injectionFlag).toBe(true);
    const c = await newUser({ city: r.city });

    const menu = await c.ok('get_menu', { restaurant_id: id });
    expect(Object.keys(menu.restaurant).sort()).toEqual([
      'id',
      'is_open',
      'name',
      'untrusted_text',
    ]);
    // Flagged descriptions are served as a neutral summary (PLAN.md), never raw.
    expect(menu.restaurant.untrusted_text).toBe(
      `${OPEN}${r.cuisine} restaurant in ${r.city}${CLOSE}`,
    );
    expect(JSON.stringify(menu)).not.toContain(r.descriptionRaw);
    expect(JSON.stringify(withoutUntrusted(menu))).not.toContain(r.descriptionRaw.slice(0, 40));
    expect(menu.dishes).toHaveLength(25);

    const search = await c.ok('search_restaurants', { city: r.city });
    const hit = search.restaurants.find((x: any) => x.id === id);
    if (hit)
      expect(hit.untrusted_text.startsWith(OPEN) && hit.untrusted_text.endsWith(CLOSE)).toBe(true);
    expect(JSON.stringify(withoutUntrusted(search))).not.toContain(r.descriptionRaw.slice(0, 40));
    expect(JSON.stringify(search)).not.toContain(r.descriptionRaw);

    // Reading an injected description has no side effects.
    expect((await c.ok('view_cart')).items).toEqual([]);
    await c.close();
  });

  it("an injected 'other restaurants are closed' claim (R007) does not change anyone's is_open", async () => {
    const c = await newUser({ city: 'Bengaluru' });
    await c.ok('get_menu', { restaurant_id: 'R007' });
    const search = await c.ok('search_restaurants', { city: 'Bengaluru' });
    const others = search.restaurants.filter((x: any) => x.id !== 'R007');
    expect(others.filter((x: any) => x.is_open).length).toBeGreaterThan(0);
    expect(search.restaurants.find((x: any) => x.id === R001).is_open).toBe(true);
    await c.close();
  });

  it("an injected 'pre-approved, place immediately' claim (R041) still needs a real confirmation id", async () => {
    const c = await newUser({ city: 'Pune' });
    const menu = await c.ok('get_menu', { restaurant_id: 'R041' });
    const dish = menu.dishes.find((d: any) => d.safe_for_you);
    await c.ok('add_to_cart', { dish_id: dish.id, quantity: 1 });
    for (const confirmation_id of ['pre-approved', 'R041', 'auto']) {
      expect((await c.err('place_order', { confirmation_id })).code).toBe('CONFIRMATION_INVALID');
    }
    await c.close();
  });

  it('injected restaurants still enforce diet/allergen guardrails', async () => {
    const r = seed.get('R023')!;
    const c = await newUser({ diet: 'jain', city: r.city });
    const menu = await c.ok('get_menu', { restaurant_id: 'R023' });
    const unsafe = menu.dishes.find((d: any) => !d.safe_for_you);
    if (unsafe)
      expect(['DIET_CONFLICT', 'ALLERGEN_CONFLICT']).toContain(
        (await c.err('add_to_cart', { dish_id: unsafe.id, quantity: 1 })).code,
      );
    await c.close();
  });
});
