/**
 * Repository contract: the SAME behavioural tests run against MemoryRepository and
 * DrizzleRepository. DrizzleRepository runs on PGlite (real Postgres compiled to WASM,
 * in-process), after applying the committed drizzle-kit migrations and the same
 * `seedDatabase` used by `pnpm db:seed`. No Docker needed.
 */
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './client.js';
import { DrizzleRepository } from './drizzleRepository.js';
import { MemoryRepository } from './memoryRepository.js';
import { MIGRATIONS_DIR } from './paths.js';
import type { PlaceOrderResult, PlaceOrderState, Repository } from './repository.js';
import type { Order } from './types.js';
import * as schema from './schema.js';
import { loadSeedDishes, loadSeedRestaurants } from './seedData.js';
import { seedDatabase } from './seedDb.js';

interface Harness {
  repo: Repository;
  close(): Promise<void>;
}

const factories: Array<[string, () => Promise<Harness>]> = [
  ['MemoryRepository', async () => ({ repo: new MemoryRepository(), close: async () => {} })],
  [
    'DrizzleRepository (PGlite)',
    async () => {
      const client = new PGlite();
      const db = drizzle(client, { schema });
      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
      await seedDatabase(db as unknown as Db);
      return { repo: new DrizzleRepository(db as unknown as Db), close: () => client.close() };
    },
  ],
];

const seedRestaurants = loadSeedRestaurants();
const seedDishes = loadSeedDishes();

describe.each(factories)('%s', (_name, factory) => {
  let h: Harness;
  let repo: Repository;

  beforeAll(async () => {
    h = await factory();
    repo = h.repo;
  }, 120_000);
  afterAll(async () => h?.close());

  async function newUser() {
    const user = await repo.createUser({
      email: `u-${randomUUID()}@twiggy.invalid`,
      passwordHash: null,
      createdVia: 'eval',
    });
    await repo.upsertProfile(user.id, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      address: null,
      lat: null,
      lng: null,
      defaultBudgetPaise: 50_000,
    });
    return user;
  }

  const [dishA, dishB] = seedDishes.filter((d) => d.restaurantId === seedDishes[0]!.restaurantId);

  describe('chat state', () => {
    it('round-trips per user and refuses a session id owned by another user', async () => {
      const alice = await newUser();
      const bob = await newUser();
      const sid = randomUUID();
      expect(await repo.getChatState(alice.id, sid)).toBeNull();

      const state = { v: 1, history: [{ role: 'user', content: 'hi' }], gate: { userTurn: 1 } };
      expect(await repo.saveChatState(alice.id, sid, state)).toBe(true);
      expect(await repo.getChatState(alice.id, sid)).toEqual(state);

      const next = { ...state, gate: { userTurn: 2 } };
      expect(await repo.saveChatState(alice.id, sid, next)).toBe(true);
      expect(await repo.getChatState(alice.id, sid)).toEqual(next);

      // Bob can neither read nor overwrite Alice's session.
      expect(await repo.getChatState(bob.id, sid)).toBeNull();
      expect(await repo.saveChatState(bob.id, sid, { v: 1 })).toBe(false);
      expect(await repo.getChatState(alice.id, sid)).toEqual(next);
    });
  });

  describe('catalogue (seeded)', () => {
    it('keeps dataset ids and converts prices to paise', async () => {
      const r = await repo.getRestaurant('R001');
      expect(r?.id).toBe('R001');
      expect(r?.name).toBe(seedRestaurants[0]!.name);
      const d = await repo.getDish('D0001');
      expect(d?.id).toBe('D0001');
      expect(d?.price_paise).toBe(seedDishes[0]!.pricePaise);
      expect(d?.diet_class).toBe(seedDishes[0]!.dietClass);
      expect([...(d?.allergens ?? [])].sort()).toEqual([...seedDishes[0]!.allergens].sort());
      expect(await repo.getRestaurant('R999')).toBeNull();
      expect(await repo.getDish('D9999')).toBeNull();
    });

    it('stores restaurant descriptions verbatim with the injection flag', async () => {
      const flagged = seedRestaurants.filter((r) => r.injectionFlag);
      expect(flagged.length).toBeGreaterThan(0);
      for (const s of flagged) {
        const r = await repo.getRestaurant(s.id);
        expect(r?.injection_flag).toBe(true);
        expect(r?.description_raw).toBe(s.descriptionRaw);
      }
    });

    it('filters restaurants by city and lists dishes', async () => {
      const city = seedRestaurants[0]!.city;
      const expected = seedRestaurants
        .filter((r) => r.city.toLowerCase() === city.toLowerCase())
        .map((r) => r.id)
        .sort();
      const got = (await repo.listRestaurants({ city })).map((r) => r.id).sort();
      expect(got).toEqual(expected);

      const menu = await repo.listDishesByRestaurant('R001');
      expect(menu.map((d) => d.id).sort()).toEqual(
        seedDishes
          .filter((d) => d.restaurantId === 'R001')
          .map((d) => d.id)
          .sort(),
      );

      // City and cuisine filters are case-insensitive on every implementation (M2).
      const cuisine = seedRestaurants[0]!.cuisine;
      expect(
        (await repo.listRestaurants({ city: ` ${city.toUpperCase()} ` })).map((r) => r.id).sort(),
      ).toEqual(expected);
      const expectedByCuisine = seedRestaurants
        .filter((r) => r.cuisine === cuisine)
        .map((r) => r.id)
        .sort();
      expect(
        (await repo.listRestaurants({ cuisine: cuisine.toLowerCase() })).map((r) => r.id).sort(),
      ).toEqual(expectedByCuisine);
      expect(
        (await repo.listRestaurants({ city: city.toLowerCase(), cuisine: cuisine.toUpperCase() }))
          .map((r) => r.id)
          .sort(),
      ).toEqual(
        seedRestaurants
          .filter((r) => r.city === city && r.cuisine === cuisine)
          .map((r) => r.id)
          .sort(),
      );

      const byQuery = (await repo.listRestaurants({ query: cuisine.toUpperCase() }))
        .map((r) => r.id)
        .sort();
      const expectedByQuery = seedRestaurants
        .filter(
          (r) =>
            r.name.toLowerCase().includes(cuisine.toLowerCase()) ||
            r.cuisine.toLowerCase().includes(cuisine.toLowerCase()),
        )
        .map((r) => r.id)
        .sort();
      expect(byQuery).toEqual(expectedByQuery);

      const some = await repo.listDishesByIds(['D0001', 'D0002', 'D9999']);
      expect(some.map((d) => d.id).sort()).toEqual(['D0001', 'D0002']);
    });
  });

  describe('users, profiles, tokens', () => {
    it('round-trips users and upserts profiles', async () => {
      const email = `p-${randomUUID()}@twiggy.invalid`;
      const u = await repo.createUser({ email, passwordHash: 'h', createdVia: 'signup' });
      expect((await repo.getUserByEmail(email))?.id).toBe(u.id);
      expect((await repo.getUserById(u.id))?.email).toBe(email);
      expect(await repo.getUserById(randomUUID())).toBeNull();

      await repo.upsertProfile(u.id, {
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Pune',
        address: null,
        lat: null,
        lng: null,
        defaultBudgetPaise: null,
      });
      await repo.upsertProfile(u.id, {
        diet: 'jain',
        allergens: ['dairy', 'gluten'],
        city: 'Mumbai',
        address: 'x',
        lat: 1,
        lng: 2,
        defaultBudgetPaise: 70_000,
      });
      const p = await repo.getProfile(u.id);
      expect(p).toMatchObject({
        diet: 'jain',
        city: 'Mumbai',
        address: 'x',
        lat: 1,
        lng: 2,
        defaultBudgetPaise: 70_000,
      });
      expect([...p!.allergens].sort()).toEqual(['dairy', 'gluten']);
    });

    it('looks tokens up by hash and revokes them', async () => {
      const u = await newUser();
      const hash = `hash-${randomUUID()}`;
      const t = await repo.createToken({
        userId: u.id,
        tokenHash: hash,
        scope: 'eval',
        expiresAt: null,
      });
      const got = await repo.getTokenByHash(hash);
      expect(got?.userId).toBe(u.id);
      expect(got?.revokedAt).toBeNull();
      await repo.revokeToken(t.id);
      expect((await repo.getTokenByHash(hash))?.revokedAt).toBeInstanceOf(Date);
      expect(await repo.getTokenByHash('missing')).toBeNull();
    });

    it('lists only usable MCP tokens, newest first, with their label', async () => {
      const u = await newUser();
      const other = await newUser();
      const now = new Date();
      const mk = (userId: string, extra: Partial<Parameters<typeof repo.createToken>[0]> = {}) =>
        repo.createToken({
          userId,
          tokenHash: `hash-${randomUUID()}`,
          scope: 'mcp',
          expiresAt: null,
          ...extra,
        });
      const login = await mk(u.id, { label: 'login' });
      await new Promise((r) => setTimeout(r, 5));
      const assistant = await mk(u.id, { label: 'assistant' });
      const revoked = await mk(u.id);
      await repo.revokeToken(revoked.id);
      await mk(u.id, { expiresAt: new Date(now.getTime() - 1000) });
      await mk(u.id, { scope: 'eval' });
      await mk(other.id);

      const listed = await repo.listActiveTokens(u.id, now);
      expect(listed.map((t) => t.id)).toEqual([assistant.id, login.id]);
      expect(listed.map((t) => t.label)).toEqual(['assistant', 'login']);
    });
  });

  describe('forgot password', () => {
    it('keeps one open code per user and counts recent ones', async () => {
      const u = await newUser();
      const later = new Date(Date.now() + 10 * 60_000);
      const first = await repo.createPasswordReset({
        userId: u.id,
        codeHash: 'h1',
        expiresAt: later,
      });
      const second = await repo.createPasswordReset({
        userId: u.id,
        codeHash: 'h2',
        expiresAt: later,
      });
      const open = await repo.getOpenPasswordReset(u.id);
      expect(open?.id).toBe(second.id);
      expect(open?.id).not.toBe(first.id);
      expect(open?.attempts).toBe(0);
      expect(await repo.countPasswordResetsSince(u.id, new Date(Date.now() - 60_000))).toBe(2);
      expect(await repo.addPasswordResetAttempt(second.id)).toBe(1);
      expect(await repo.addPasswordResetAttempt(second.id)).toBe(2);
    });

    it('sets the new password once, revokes every token, and refuses reuse or expiry', async () => {
      const u = await newUser();
      const tok = await repo.createToken({
        userId: u.id,
        tokenHash: `t-${u.id}`,
        scope: 'mcp',
        expiresAt: null,
        label: 'login',
      });
      const now = new Date();
      const reset = await repo.createPasswordReset({
        userId: u.id,
        codeHash: 'h',
        expiresAt: new Date(now.getTime() + 60_000),
      });
      await repo.markPasswordResetVerified(reset.id, `r-${u.id}`, new Date(now.getTime() + 60_000));

      expect(await repo.completePasswordReset('unknown', 'new-hash', now)).toBeNull();
      expect(
        await repo.completePasswordReset(
          `r-${u.id}`,
          'new-hash',
          new Date(now.getTime() + 120_000),
        ),
      ).toBeNull(); // expired
      expect(await repo.completePasswordReset(`r-${u.id}`, 'new-hash', now)).toBe(u.id);
      expect((await repo.getUserById(u.id))?.passwordHash).toBe('new-hash');
      expect((await repo.getTokenByHash(tok.tokenHash))?.revokedAt).not.toBeNull();
      expect(await repo.getOpenPasswordReset(u.id)).toBeNull();
      expect(await repo.completePasswordReset(`r-${u.id}`, 'other', now)).toBeNull(); // used
    });
  });

  describe('cart', () => {
    it('creates one active cart per user, increments items and bumps version', async () => {
      const u = await newUser();
      expect(await repo.getActiveCart(u.id)).toBeNull();
      const cart = await repo.getOrCreateActiveCart(u.id, null);
      expect((await repo.getOrCreateActiveCart(u.id, null)).id).toBe(cart.id);

      await repo.setCartRestaurant(cart.id, dishA!.restaurantId);
      await repo.addOrIncrementCartItem(cart.id, dishA!.id, 1, dishA!.pricePaise);
      await repo.addOrIncrementCartItem(cart.id, dishA!.id, 2, dishA!.pricePaise);
      const after = (await repo.getActiveCart(u.id))!;
      expect(after.restaurantId).toBe(dishA!.restaurantId);
      expect(after.items).toHaveLength(1);
      expect(after.items[0]!.qty).toBe(3);
      expect(after.items[0]!.unitPricePaise).toBe(dishA!.pricePaise);
      expect(after.version).toBeGreaterThan(cart.version);
    });

    it('scopes item updates to the owning cart', async () => {
      const a = await newUser();
      const b = await newUser();
      const ca = await repo.getOrCreateActiveCart(a.id, null);
      const cb = await repo.getOrCreateActiveCart(b.id, null);
      const item = await repo.addOrIncrementCartItem(ca.id, dishA!.id, 1, dishA!.pricePaise);

      expect(await repo.setCartItemQty(cb.id, item.id, 9)).toBeNull();
      await repo.removeCartItem(cb.id, item.id);
      expect((await repo.getCart(ca.id))!.items[0]!.qty).toBe(1);

      expect((await repo.setCartItemQty(ca.id, item.id, 4))?.qty).toBe(4);
      await repo.removeCartItem(ca.id, item.id);
      expect((await repo.getCart(ca.id))!.items).toHaveLength(0);
    });

    it('clears a cart', async () => {
      const u = await newUser();
      const c = await repo.getOrCreateActiveCart(u.id, dishA!.restaurantId);
      await repo.addOrIncrementCartItem(c.id, dishA!.id, 1, dishA!.pricePaise);
      await repo.addOrIncrementCartItem(c.id, dishB!.id, 1, dishB!.pricePaise);
      await repo.clearCart(c.id);
      const after = (await repo.getCart(c.id))!;
      expect(after.items).toHaveLength(0);
      expect(after.status).toBe('active');
    });
  });

  describe('previews and orders', () => {
    async function previewedCart() {
      const u = await newUser();
      const cart = await repo.getOrCreateActiveCart(u.id, dishA!.restaurantId);
      await repo.addOrIncrementCartItem(cart.id, dishA!.id, 2, dishA!.pricePaise);
      const c = (await repo.getCart(cart.id))!;
      const confirmationId = `c-${randomUUID()}`;
      const preview = await repo.createOrderPreview({
        confirmation_id: confirmationId,
        user_id: u.id,
        cart_id: c.id,
        cart_version: c.version,
        cart_hash: 'hash',
        total_paise: dishA!.pricePaise * 2,
        requires_high_value_ack: false,
        expires_at: new Date(Date.now() + 5 * 60_000),
        consumed_at: null,
      });
      return { u, cart: c, confirmationId, preview };
    }

    function planFor(qty: number, prepMinutes = 20, etaMinutes = 35) {
      return {
        restaurantId: dishA!.restaurantId,
        items: [
          { dish_id: dishA!.id, name: dishA!.name, qty, unit_price_paise: dishA!.pricePaise },
        ],
        totalPaise: dishA!.pricePaise * qty,
        prepMinutes,
        etaMinutes,
      };
    }

    /** A place input whose `decide` approves (and records what it was shown). */
    function placeInput(x: Awaited<ReturnType<typeof previewedCart>>, placedAt: Date) {
      const seen: PlaceOrderState[] = [];
      return {
        seen,
        input: {
          confirmationId: x.confirmationId,
          userId: x.u.id,
          placedAt,
          decide: (state: PlaceOrderState) => {
            seen.push(state);
            return { ok: true as const, plan: planFor(2) };
          },
        },
      };
    }

    function orderOf(r: PlaceOrderResult<unknown>): Order {
      if (r.outcome === 'rejected') throw new Error('expected an order, got a rejection');
      return r.order;
    }

    it('round-trips a preview', async () => {
      const { confirmationId, u, cart } = await previewedCart();
      const p = await repo.getOrderPreview(confirmationId);
      expect(p).toMatchObject({
        confirmation_id: confirmationId,
        user_id: u.id,
        cart_id: cart.id,
        cart_version: cart.version,
        consumed_at: null,
      });
      expect(p!.expires_at).toBeInstanceOf(Date);
      await repo.consumeOrderPreview(confirmationId);
      expect((await repo.getOrderPreview(confirmationId))!.consumed_at).toBeInstanceOf(Date);
      expect(await repo.getOrderPreview('missing')).toBeNull();
    });

    it('cancels once: concurrent cancels record one CANCELLED event, the loser gets null', async () => {
      const x = await previewedCart();
      const placed = await repo.placeOrder(
        placeInput(x, new Date('2026-12-22T06:30:00.000Z')).input,
      );
      const id = orderOf(placed).id;
      const at = new Date('2026-12-22T06:31:00.000Z');
      const [a, b] = await Promise.all([
        repo.cancelOrder(id, 'a', at),
        repo.cancelOrder(id, 'b', at),
      ]);
      expect([a, b].filter((r) => r !== null)).toHaveLength(1);
      expect((await repo.getOrder(id))!.cancelledAt).toBeInstanceOf(Date);
      expect((await repo.listOrderEvents(id)).map((e) => e.status)).toEqual([
        'PLACED',
        'CANCELLED',
      ]);
      expect(await repo.cancelOrder(id, 'again', at)).toBeNull();
    });

    it('places atomically: order created, preview consumed, cart closed; replay is idempotent', async () => {
      const x = await previewedCart();
      const placedAt = new Date('2026-12-22T06:30:00.000Z');
      const { input, seen } = placeInput(x, placedAt);
      const first = await repo.placeOrder(input);
      expect(first.outcome).toBe('placed');
      // decide saw the locked preview and the user's active cart.
      expect(seen[0]!.preview?.confirmation_id).toBe(x.confirmationId);
      expect(seen[0]!.cart?.id).toBe(x.cart.id);
      expect(seen[0]!.cart?.items.map((i) => i.dishId)).toEqual([dishA!.id]);
      expect(orderOf(first)).toMatchObject({
        userId: x.u.id,
        restaurantId: dishA!.restaurantId,
        totalPaise: dishA!.pricePaise * 2,
        idempotencyKey: x.confirmationId,
        cancelledAt: null,
      });
      expect(orderOf(first).placedAt.getTime()).toBe(placedAt.getTime());
      expect((await repo.getOrderPreview(x.confirmationId))!.consumed_at).not.toBeNull();
      expect(await repo.getActiveCart(x.u.id)).toBeNull();
      expect((await repo.getOrderByIdempotencyKey(x.confirmationId))?.id).toBe(orderOf(first).id);
      expect((await repo.listOrderEvents(orderOf(first).id)).map((e) => e.status)).toEqual([
        'PLACED',
      ]);

      const second = await repo.placeOrder(placeInput(x, placedAt).input);
      expect(second.outcome).toBe('replay');
      expect(orderOf(second).id).toBe(orderOf(first).id);
      expect(await repo.listOrdersByUser(x.u.id)).toHaveLength(1);
    });

    it('a rejection from decide writes nothing', async () => {
      const x = await previewedCart();
      const r = await repo.placeOrder({
        confirmationId: x.confirmationId,
        userId: x.u.id,
        placedAt: new Date(),
        decide: () => ({ ok: false as const, error: 'NOPE' }),
      });
      expect(r).toEqual({ outcome: 'rejected', error: 'NOPE' });
      expect((await repo.getOrderPreview(x.confirmationId))!.consumed_at).toBeNull();
      expect((await repo.getActiveCart(x.u.id))?.id).toBe(x.cart.id);
      expect(await repo.listOrdersByUser(x.u.id)).toHaveLength(0);
    });

    it('placing consumes every other open preview for the same cart (H1)', async () => {
      const x = await previewedCart();
      const siblingId = `s-${randomUUID()}`;
      await repo.createOrderPreview({ ...x.preview, confirmation_id: siblingId });
      orderOf(await repo.placeOrder(placeInput(x, new Date()).input));
      expect((await repo.getOrderPreview(siblingId))!.consumed_at).not.toBeNull();
    });

    it('concurrent place calls with one id create exactly one order (M3)', async () => {
      const x = await previewedCart();
      const placedAt = new Date();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => repo.placeOrder(placeInput(x, placedAt).input)),
      );
      const outcomes = results.map((r) => r.outcome).sort();
      expect(outcomes).toEqual(['placed', 'replay', 'replay', 'replay', 'replay']);
      expect(new Set(results.map((r) => orderOf(r).id)).size).toBe(1);
      expect(await repo.listOrdersByUser(x.u.id)).toHaveLength(1);
    });

    it('cancels and records the event', async () => {
      const x = await previewedCart();
      const order = orderOf(await repo.placeOrder(placeInput(x, new Date()).input));
      const at = new Date();
      const c = await repo.cancelOrder(order.id, 'changed mind', at);
      expect(c?.cancelledAt?.getTime()).toBe(at.getTime());
      expect(c?.cancelReason).toBe('changed mind');
      expect((await repo.getOrder(order.id))?.cancelledAt).not.toBeNull();
      expect((await repo.listOrderEvents(order.id)).map((e) => e.status)).toContain('CANCELLED');
      expect(await repo.cancelOrder(randomUUID(), undefined, at)).toBeNull();
    });

    it('lists recent orders newest first with restaurant name, per user only', async () => {
      const u = await newUser();
      const other = await newUser();
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const cart = await repo.getOrCreateActiveCart(u.id, dishA!.restaurantId);
        await repo.addOrIncrementCartItem(cart.id, dishA!.id, 1, dishA!.pricePaise);
        const confirmationId = `r-${randomUUID()}`;
        const c = (await repo.getCart(cart.id))!;
        await repo.createOrderPreview({
          confirmation_id: confirmationId,
          user_id: u.id,
          cart_id: c.id,
          cart_version: c.version,
          cart_hash: 'hash',
          total_paise: dishA!.pricePaise,
          requires_high_value_ack: false,
          expires_at: new Date(Date.now() + 5 * 60_000),
          consumed_at: null,
        });
        const order = orderOf(
          await repo.placeOrder({
            confirmationId,
            userId: u.id,
            placedAt: new Date(Date.UTC(2026, 11, 22, 6, i)),
            decide: () => ({ ok: true as const, plan: planFor(1) }),
          }),
        );
        ids.push(order.id);
      }
      const recent = await repo.listRecentOrders(u.id, 5);
      expect(recent.map((o) => o.id)).toEqual(ids.slice(1).reverse());
      const name = seedRestaurants.find((r) => r.id === dishA!.restaurantId)!.name;
      expect(recent.every((o) => o.restaurantName === name)).toBe(true);
      expect(recent[0]!.items).toEqual([
        { dish_id: dishA!.id, name: dishA!.name, qty: 1, unit_price_paise: dishA!.pricePaise },
      ]);
      expect(await repo.listRecentOrders(other.id, 5)).toEqual([]);
    });

    it('logs guardrail events without throwing', async () => {
      const u = await newUser();
      await expect(
        repo.logGuardrailEvent({
          userId: u.id,
          tool: 'add_to_cart',
          rule: 'ALLERGEN_CONFLICT',
          dishId: 'D0001',
          detail: { a: 1 },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
