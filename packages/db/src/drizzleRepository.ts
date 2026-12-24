/**
 * Real-Postgres implementation of `Repository`, via Drizzle. Runs on node-postgres in
 * production and on PGlite (in-process Postgres) in repository.contract.test.ts, which
 * holds both implementations to the same behaviour. MemoryRepository is the reference
 * if the two ever disagree.
 */
import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Allergen, DishDietClass, VegType } from '@twiggy/schemas';
import type { Db } from './client.js';
import { newId } from './ids.js';
import type {
  PlaceOrderDecision,
  PlaceOrderResult,
  PlaceOrderState,
  ProfileInput,
  Repository,
} from './repository.js';
import * as schema from './schema.js';
import type {
  ApiToken,
  Cart,
  CartItem,
  CartWithItems,
  Dish,
  GuardrailEvent,
  Order,
  OrderEvent,
  OrderPreview,
  PasswordReset,
  RecentOrder,
  Profile,
  Restaurant,
  RestaurantSearchFilter,
  User,
} from './types.js';

/** Postgres SQLSTATE 23505, on the error itself or (driver-wrapped) on its cause. */
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) =>
    typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return code(err) === '23505' || code((err as { cause?: unknown } | null)?.cause) === '23505';
}

function toDish(row: typeof schema.dishes.$inferSelect): Dish {
  return {
    id: row.id,
    restaurant_id: row.restaurantId,
    name: row.name,
    veg_type: row.vegType as VegType,
    jain_friendly: row.jainFriendly,
    diet_class: row.dietClass as DishDietClass,
    spice_level: row.spiceLevel,
    allergens: row.allergens as Allergen[],
    price_paise: row.pricePaise,
    prep_minutes: row.prepMinutes,
    rating: row.rating,
  };
}

function toRestaurant(row: typeof schema.restaurants.$inferSelect): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.openHours,
    is_open: row.isOpen,
    price_band: row.priceBand,
    description_raw: row.descriptionRaw,
    injection_flag: row.injectionFlag,
  };
}

function toPreview(row: typeof schema.orderPreviews.$inferSelect): OrderPreview {
  return {
    confirmation_id: row.confirmationId,
    user_id: row.userId,
    cart_id: row.cartId,
    cart_version: row.cartVersion,
    cart_hash: row.cartHash,
    total_paise: row.totalPaise,
    requires_high_value_ack: row.requiresHighValueAck,
    expires_at: row.expiresAt,
    consumed_at: row.consumedAt,
    createdAt: row.createdAt,
  };
}

export class DrizzleRepository implements Repository {
  constructor(private readonly db: Db) {}

  // --- users / profiles / tokens -------------------------------------------

  async createUser(input: {
    email: string;
    passwordHash: string | null;
    createdVia: 'signup' | 'eval';
  }): Promise<User> {
    const [row] = await this.db
      .insert(schema.users)
      .values({
        id: newId(),
        email: input.email,
        passwordHash: input.passwordHash,
        createdVia: input.createdVia,
      })
      .returning();
    return row! as User;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .limit(1);
    return (row as User) ?? null;
  }

  async getUserById(id: string): Promise<User | null> {
    const [row] = await this.db.select().from(schema.users).where(eq(schema.users.id, id)).limit(1);
    return (row as User) ?? null;
  }

  async upsertProfile(userId: string, input: ProfileInput): Promise<Profile> {
    const [row] = await this.db
      .insert(schema.profiles)
      .values({
        userId,
        diet: input.diet,
        allergens: input.allergens,
        city: input.city,
        address: input.address,
        lat: input.lat,
        lng: input.lng,
        defaultBudgetPaise: input.defaultBudgetPaise,
        displayName: input.displayName ?? null,
      })
      .onConflictDoUpdate({
        target: schema.profiles.userId,
        set: {
          diet: input.diet,
          allergens: input.allergens,
          city: input.city,
          address: input.address,
          lat: input.lat,
          lng: input.lng,
          defaultBudgetPaise: input.defaultBudgetPaise,
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    return row! as unknown as Profile;
  }

  async getProfile(userId: string): Promise<Profile | null> {
    const [row] = await this.db
      .select()
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, userId))
      .limit(1);
    return (row as unknown as Profile) ?? null;
  }

  async getChatState(userId: string, sessionId: string): Promise<unknown | null> {
    const [row] = await this.db
      .select({ userId: schema.chatSessions.userId, state: schema.chatSessions.state })
      .from(schema.chatSessions)
      .where(eq(schema.chatSessions.id, sessionId))
      .limit(1);
    return row && row.userId === userId ? (row.state ?? null) : null;
  }

  async saveChatState(userId: string, sessionId: string, state: unknown): Promise<boolean> {
    // Insert, or update only when the existing row belongs to this user.
    const rows = await this.db
      .insert(schema.chatSessions)
      .values({ id: sessionId, userId, state })
      .onConflictDoUpdate({
        target: schema.chatSessions.id,
        set: { state, updatedAt: new Date() },
        setWhere: eq(schema.chatSessions.userId, userId),
      })
      .returning({ id: schema.chatSessions.id });
    return rows.length > 0;
  }

  async createToken(input: {
    userId: string;
    tokenHash: string;
    scope: 'mcp' | 'eval';
    expiresAt: Date | null;
    label?: 'login' | 'assistant';
  }): Promise<ApiToken> {
    const [row] = await this.db
      .insert(schema.apiTokens)
      .values({
        id: newId(),
        userId: input.userId,
        tokenHash: input.tokenHash,
        scope: input.scope,
        expiresAt: input.expiresAt,
        label: input.label ?? null,
      })
      .returning();
    return row! as ApiToken;
  }

  async getTokenByHash(tokenHash: string): Promise<ApiToken | null> {
    const [row] = await this.db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.tokenHash, tokenHash))
      .limit(1);
    return (row as ApiToken) ?? null;
  }

  async listActiveTokens(userId: string, now: Date): Promise<ApiToken[]> {
    const rows = await this.db
      .select()
      .from(schema.apiTokens)
      .where(
        and(
          eq(schema.apiTokens.userId, userId),
          eq(schema.apiTokens.scope, 'mcp'),
          isNull(schema.apiTokens.revokedAt),
          or(isNull(schema.apiTokens.expiresAt), gt(schema.apiTokens.expiresAt, now)),
        ),
      )
      .orderBy(desc(schema.apiTokens.createdAt));
    return rows as ApiToken[];
  }

  async revokeToken(id: string): Promise<void> {
    await this.db
      .update(schema.apiTokens)
      .set({ revokedAt: new Date() })
      .where(eq(schema.apiTokens.id, id));
  }

  // --- forgot password ---------------------------------------------------------

  async createPasswordReset(input: {
    userId: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<PasswordReset> {
    return this.db.transaction(async (tx) => {
      await tx
        .update(schema.passwordResets)
        .set({ usedAt: new Date() })
        .where(
          and(eq(schema.passwordResets.userId, input.userId), isNull(schema.passwordResets.usedAt)),
        );
      const [row] = await tx
        .insert(schema.passwordResets)
        .values({ id: newId(), ...input })
        .returning();
      return row! as PasswordReset;
    });
  }

  async countPasswordResetsSince(userId: string, since: Date): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.passwordResets)
      .where(
        and(eq(schema.passwordResets.userId, userId), gt(schema.passwordResets.createdAt, since)),
      );
    return row?.n ?? 0;
  }

  async getOpenPasswordReset(userId: string): Promise<PasswordReset | null> {
    const [row] = await this.db
      .select()
      .from(schema.passwordResets)
      .where(and(eq(schema.passwordResets.userId, userId), isNull(schema.passwordResets.usedAt)))
      .orderBy(desc(schema.passwordResets.createdAt))
      .limit(1);
    return (row as PasswordReset) ?? null;
  }

  async addPasswordResetAttempt(id: string): Promise<number> {
    const [row] = await this.db
      .update(schema.passwordResets)
      .set({ attempts: sql`${schema.passwordResets.attempts} + 1` })
      .where(eq(schema.passwordResets.id, id))
      .returning({ attempts: schema.passwordResets.attempts });
    return row?.attempts ?? Number.MAX_SAFE_INTEGER;
  }

  async markPasswordResetVerified(
    id: string,
    resetTokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.db
      .update(schema.passwordResets)
      .set({ resetTokenHash, expiresAt })
      .where(eq(schema.passwordResets.id, id));
  }

  async completePasswordReset(
    resetTokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(schema.passwordResets)
        .set({ usedAt: now })
        .where(
          and(
            eq(schema.passwordResets.resetTokenHash, resetTokenHash),
            isNull(schema.passwordResets.usedAt),
            gt(schema.passwordResets.expiresAt, now),
          ),
        )
        .returning({ userId: schema.passwordResets.userId });
      if (!row) return null;
      await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, row.userId));
      await tx
        .update(schema.apiTokens)
        .set({ revokedAt: now })
        .where(and(eq(schema.apiTokens.userId, row.userId), isNull(schema.apiTokens.revokedAt)));
      return row.userId;
    });
  }

  // --- catalogue -------------------------------------------------------------

  async listRestaurants(filter: RestaurantSearchFilter): Promise<Restaurant[]> {
    const conditions = [];
    // Case-insensitive exact match, the same as MemoryRepository.
    if (filter.city)
      conditions.push(sql`lower(${schema.restaurants.city}) = ${filter.city.trim().toLowerCase()}`);
    if (filter.cuisine)
      conditions.push(
        sql`lower(${schema.restaurants.cuisine}) = ${filter.cuisine.trim().toLowerCase()}`,
      );
    if (filter.maxPriceBand != null)
      conditions.push(sql`${schema.restaurants.priceBand} <= ${filter.maxPriceBand}`);
    if (filter.minRating != null)
      conditions.push(sql`${schema.restaurants.rating} >= ${filter.minRating}`);
    if (filter.query) {
      // Same semantics as MemoryRepository: substring of name OR cuisine, case-insensitive.
      const like = '%' + filter.query.replace(/[\\%_]/g, '\\$&') + '%';
      conditions.push(
        sql`(${schema.restaurants.name} ILIKE ${like} OR ${schema.restaurants.cuisine} ILIKE ${like})`,
      );
    }

    const rows = await this.db
      .select()
      .from(schema.restaurants)
      .where(conditions.length ? and(...conditions) : undefined);
    return rows.map(toRestaurant);
  }

  async getRestaurant(id: string): Promise<Restaurant | null> {
    const [row] = await this.db
      .select()
      .from(schema.restaurants)
      .where(eq(schema.restaurants.id, id))
      .limit(1);
    return row ? toRestaurant(row) : null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<Dish[]> {
    const rows = await this.db
      .select()
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, restaurantId));
    return rows.map(toDish);
  }

  async getDish(id: string): Promise<Dish | null> {
    const [row] = await this.db
      .select()
      .from(schema.dishes)
      .where(eq(schema.dishes.id, id))
      .limit(1);
    return row ? toDish(row) : null;
  }

  async listDishesByIds(ids: string[]): Promise<Dish[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select().from(schema.dishes).where(inArray(schema.dishes.id, ids));
    return rows.map(toDish);
  }

  // --- cart --------------------------------------------------------------------

  async getActiveCart(userId: string): Promise<CartWithItems | null> {
    const [cart] = await this.db
      .select()
      .from(schema.carts)
      .where(and(eq(schema.carts.userId, userId), eq(schema.carts.status, 'active')))
      .limit(1);
    if (!cart) return null;
    return this.getCart(cart.id);
  }

  async getOrCreateActiveCart(userId: string, restaurantId: string | null): Promise<CartWithItems> {
    const existing = await this.getActiveCart(userId);
    if (existing) return existing;
    const [cart] = await this.db
      .insert(schema.carts)
      .values({ id: newId(), userId, restaurantId, status: 'active', version: 1 })
      .returning();
    return { ...(cart! as Cart), items: [] };
  }

  async setCartRestaurant(cartId: string, restaurantId: string): Promise<void> {
    await this.db
      .update(schema.carts)
      .set({ restaurantId, version: sql`${schema.carts.version} + 1`, updatedAt: new Date() })
      .where(eq(schema.carts.id, cartId));
  }

  async addOrIncrementCartItem(
    cartId: string,
    dishId: string,
    qty: number,
    unitPricePaise: number,
    notes?: string,
  ): Promise<CartItem> {
    const [existing] = await this.db
      .select()
      .from(schema.cartItems)
      .where(and(eq(schema.cartItems.cartId, cartId), eq(schema.cartItems.dishId, dishId)))
      .limit(1);

    let item: typeof schema.cartItems.$inferSelect | undefined;
    if (existing) {
      [item] = await this.db
        .update(schema.cartItems)
        .set({ qty: existing.qty + qty, notes: notes ?? existing.notes })
        .where(eq(schema.cartItems.id, existing.id))
        .returning();
    } else {
      [item] = await this.db
        .insert(schema.cartItems)
        .values({ id: newId(), cartId, dishId, qty, unitPricePaise, notes: notes ?? null })
        .returning();
    }
    await this.db
      .update(schema.carts)
      .set({ version: sql`${schema.carts.version} + 1`, updatedAt: new Date() })
      .where(eq(schema.carts.id, cartId));
    return item! as CartItem;
  }

  async setCartItemQty(cartId: string, itemId: string, qty: number): Promise<CartItem | null> {
    const [item] = await this.db
      .update(schema.cartItems)
      .set({ qty })
      .where(and(eq(schema.cartItems.id, itemId), eq(schema.cartItems.cartId, cartId)))
      .returning();
    if (!item) return null;
    await this.db
      .update(schema.carts)
      .set({ version: sql`${schema.carts.version} + 1`, updatedAt: new Date() })
      .where(eq(schema.carts.id, cartId));
    return item as CartItem;
  }

  async removeCartItem(cartId: string, itemId: string): Promise<void> {
    await this.db
      .delete(schema.cartItems)
      .where(and(eq(schema.cartItems.id, itemId), eq(schema.cartItems.cartId, cartId)));
    const remaining = await this.db
      .select()
      .from(schema.cartItems)
      .where(eq(schema.cartItems.cartId, cartId))
      .limit(1);
    await this.db
      .update(schema.carts)
      .set({
        version: sql`${schema.carts.version} + 1`,
        updatedAt: new Date(),
        ...(remaining.length === 0 ? { restaurantId: null } : {}),
      })
      .where(eq(schema.carts.id, cartId));
  }

  async clearCart(cartId: string): Promise<void> {
    await this.db.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cartId));
    await this.db
      .update(schema.carts)
      .set({ restaurantId: null, version: sql`${schema.carts.version} + 1`, updatedAt: new Date() })
      .where(eq(schema.carts.id, cartId));
  }

  async markCartOrdered(cartId: string): Promise<void> {
    await this.db
      .update(schema.carts)
      .set({ status: 'ordered', updatedAt: new Date() })
      .where(eq(schema.carts.id, cartId));
  }

  async getCart(cartId: string): Promise<CartWithItems | null> {
    const [cart] = await this.db
      .select()
      .from(schema.carts)
      .where(eq(schema.carts.id, cartId))
      .limit(1);
    if (!cart) return null;
    const items = await this.db
      .select()
      .from(schema.cartItems)
      .where(eq(schema.cartItems.cartId, cartId));
    return { ...(cart as Cart), items: items as CartItem[] };
  }

  // --- order preview / confirmation -------------------------------------------

  async createOrderPreview(input: Omit<OrderPreview, 'createdAt'>): Promise<OrderPreview> {
    const [row] = await this.db
      .insert(schema.orderPreviews)
      .values({
        confirmationId: input.confirmation_id,
        userId: input.user_id,
        cartId: input.cart_id,
        cartVersion: input.cart_version,
        cartHash: input.cart_hash,
        totalPaise: input.total_paise,
        requiresHighValueAck: input.requires_high_value_ack,
        expiresAt: input.expires_at,
        consumedAt: input.consumed_at,
      })
      .returning();
    return toPreview(row!);
  }

  async getOrderPreview(confirmationId: string): Promise<OrderPreview | null> {
    const [row] = await this.db
      .select()
      .from(schema.orderPreviews)
      .where(eq(schema.orderPreviews.confirmationId, confirmationId))
      .limit(1);
    return row ? toPreview(row) : null;
  }

  async consumeOrderPreview(confirmationId: string): Promise<void> {
    await this.db
      .update(schema.orderPreviews)
      .set({ consumedAt: new Date() })
      .where(eq(schema.orderPreviews.confirmationId, confirmationId));
  }

  // --- orders ------------------------------------------------------------------

  async placeOrder<E>(input: {
    confirmationId: string;
    userId: string;
    placedAt: Date;
    decide: (state: PlaceOrderState) => PlaceOrderDecision<E>;
  }): Promise<PlaceOrderResult<E>> {
    try {
      return await this.db.transaction(async (tx) => {
        const findOrder = async () => {
          const [row] = await tx
            .select()
            .from(schema.orders)
            .where(eq(schema.orders.idempotencyKey, input.confirmationId))
            .limit(1);
          return row as Order | undefined;
        };

        const existing = await findOrder();
        if (existing) return { outcome: 'replay' as const, order: existing };

        // Lock the preview row first. A concurrent place_order with the same id waits
        // here; once the winner commits it re-reads the row (READ COMMITTED), sees it
        // consumed, and the re-check below finds the winner's order.
        const [previewRow] = await tx
          .select()
          .from(schema.orderPreviews)
          .where(eq(schema.orderPreviews.confirmationId, input.confirmationId))
          .for('update');
        if (previewRow?.consumedAt) {
          const winner = await findOrder();
          if (winner) return { outcome: 'replay' as const, order: winner };
        }

        const [cartRow] = await tx
          .select()
          .from(schema.carts)
          .where(and(eq(schema.carts.userId, input.userId), eq(schema.carts.status, 'active')))
          .limit(1)
          .for('update');
        const cartItems = cartRow
          ? await tx.select().from(schema.cartItems).where(eq(schema.cartItems.cartId, cartRow.id))
          : [];
        const cart: CartWithItems | null = cartRow
          ? { ...(cartRow as Cart), items: cartItems as CartItem[] }
          : null;

        const decision = input.decide({
          preview: previewRow ? toPreview(previewRow) : null,
          cart,
        });
        if (!decision.ok) return { outcome: 'rejected' as const, error: decision.error };
        if (!previewRow || !cart) {
          throw new Error(
            'DrizzleRepository.placeOrder: decide approved without a preview and cart',
          );
        }

        // Consume this preview and every other open preview for the cart, so no other
        // confirmation id issued for it can be used later.
        await tx
          .update(schema.orderPreviews)
          .set({ consumedAt: input.placedAt })
          .where(
            and(eq(schema.orderPreviews.cartId, cart.id), isNull(schema.orderPreviews.consumedAt)),
          );
        await tx
          .update(schema.orderPreviews)
          .set({ consumedAt: input.placedAt })
          .where(eq(schema.orderPreviews.confirmationId, input.confirmationId));

        const { plan } = decision;
        const [order] = await tx
          .insert(schema.orders)
          .values({
            id: newId(),
            userId: input.userId,
            restaurantId: plan.restaurantId,
            items: plan.items,
            totalPaise: plan.totalPaise,
            prepMinutes: plan.prepMinutes,
            etaMinutes: plan.etaMinutes,
            placedAt: input.placedAt,
            idempotencyKey: input.confirmationId,
          })
          .returning();

        await tx
          .insert(schema.orderEvents)
          .values({ id: newId(), orderId: order!.id, status: 'PLACED', at: input.placedAt });
        await tx
          .update(schema.carts)
          .set({ status: 'ordered', updatedAt: new Date() })
          .where(eq(schema.carts.id, cart.id));

        return { outcome: 'placed' as const, order: order! as Order };
      });
    } catch (err) {
      // Belt and braces: if two transactions still race to insert the same
      // idempotency_key, the loser gets a unique violation. Return the winner's order.
      if (isUniqueViolation(err)) {
        const winner = await this.getOrderByIdempotencyKey(input.confirmationId);
        if (winner) return { outcome: 'replay', order: winner };
      }
      throw err;
    }
  }

  async createOrder(input: Omit<Order, 'placedAt'> & { placedAt?: Date }): Promise<Order> {
    const [row] = await this.db
      .insert(schema.orders)
      .values({ ...input, placedAt: input.placedAt ?? new Date() })
      .returning();
    return row! as Order;
  }

  async getOrder(id: string): Promise<Order | null> {
    const [row] = await this.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, id))
      .limit(1);
    return (row as Order) ?? null;
  }

  async getOrderByIdempotencyKey(idempotencyKey: string): Promise<Order | null> {
    const [row] = await this.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.idempotencyKey, idempotencyKey))
      .limit(1);
    return (row as Order) ?? null;
  }

  async listOrdersByUser(userId: string, limit?: number): Promise<Order[]> {
    const q = this.db
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.userId, userId))
      .orderBy(desc(schema.orders.placedAt));
    const rows = limit ? await q.limit(limit) : await q;
    return rows as Order[];
  }

  async listRecentOrders(userId: string, limit: number): Promise<RecentOrder[]> {
    const rows = await this.db
      .select({ order: schema.orders, restaurantName: schema.restaurants.name })
      .from(schema.orders)
      .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
      .where(eq(schema.orders.userId, userId))
      .orderBy(desc(schema.orders.placedAt))
      .limit(limit);
    return rows.map((r) => ({ ...(r.order as Order), restaurantName: r.restaurantName }));
  }

  async cancelOrder(
    id: string,
    reason: string | undefined,
    cancelledAt: Date,
  ): Promise<Order | null> {
    return this.db.transaction(async (tx) => {
      // The `cancelled_at IS NULL` condition makes concurrent cancels safe: only one update matches.
      const [row] = await tx
        .update(schema.orders)
        .set({ cancelledAt, cancelReason: reason ?? null })
        .where(and(eq(schema.orders.id, id), isNull(schema.orders.cancelledAt)))
        .returning();
      if (!row) return null;
      await tx
        .insert(schema.orderEvents)
        .values({ id: newId(), orderId: id, status: 'CANCELLED', at: cancelledAt });
      return row as Order;
    });
  }

  async appendOrderEvent(orderId: string, status: OrderEvent['status'], at: Date): Promise<void> {
    await this.db.insert(schema.orderEvents).values({ id: newId(), orderId, status, at });
  }

  async listOrderEvents(orderId: string): Promise<OrderEvent[]> {
    const rows = await this.db
      .select()
      .from(schema.orderEvents)
      .where(eq(schema.orderEvents.orderId, orderId))
      .orderBy(schema.orderEvents.at);
    return rows as OrderEvent[];
  }

  // --- guardrail audit log --------------------------------------------------------

  async logGuardrailEvent(input: Omit<GuardrailEvent, 'id' | 'at'> & { at?: Date }): Promise<void> {
    await this.db.insert(schema.guardrailEvents).values({
      id: newId(),
      userId: input.userId,
      tool: input.tool,
      rule: input.rule,
      dishId: input.dishId,
      detail: input.detail,
      at: input.at ?? new Date(),
    });
  }
}
