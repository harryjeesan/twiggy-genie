/**
 * In-process repository, seeded from data/*.json at construction, used whenever
 * DATABASE_URL isn't set (dev and the REST/MCP integration suites). It implements the
 * exact same `Repository` interface as DrizzleRepository, so nothing above this layer
 * (REST routes, MCP tools) needs to know which one is live.
 *
 * Not a toy: every guardrail-relevant invariant (one active cart per user, price
 * snapshot at add time, single-use confirmation ids, idempotent place_order) is
 * enforced here exactly as it would be in Postgres, just with Maps instead of tables
 * and "atomic because single-threaded" instead of real transactions.
 */
import { newId } from './ids.js';
import { loadSeedDishes, loadSeedRestaurants } from './seedData.js';
import type {
  PlaceOrderDecision,
  PlaceOrderResult,
  PlaceOrderState,
  ProfileInput,
  Repository,
} from './repository.js';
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

export class MemoryRepository implements Repository {
  private users = new Map<string, User>();
  private usersByEmail = new Map<string, string>();
  private profiles = new Map<string, Profile>();
  private chatStates = new Map<string, { userId: string; state: unknown }>();
  private tokens = new Map<string, ApiToken>();
  private tokensByHash = new Map<string, string>();
  private passwordResets = new Map<string, PasswordReset>();

  private restaurants = new Map<string, Restaurant>();
  private dishes = new Map<string, Dish>();
  private dishIdsByRestaurant = new Map<string, string[]>();

  private carts = new Map<string, Cart>();
  private cartItems = new Map<string, CartItem>();
  private cartItemIdsByCart = new Map<string, string[]>();
  private activeCartIdByUser = new Map<string, string>();

  private orderPreviews = new Map<string, OrderPreview>();
  private orders = new Map<string, Order>();
  private orderIdByIdempotencyKey = new Map<string, string>();
  private orderIdsByUser = new Map<string, string[]>();
  private orderEventsByOrder = new Map<string, OrderEvent[]>();

  private guardrailEvents: GuardrailEvent[] = [];

  constructor() {
    for (const r of loadSeedRestaurants()) {
      this.restaurants.set(r.id, {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.openHours,
        is_open: r.isOpen,
        price_band: r.priceBand,
        description_raw: r.descriptionRaw,
        injection_flag: r.injectionFlag,
      });
    }
    for (const d of loadSeedDishes()) {
      const dish: Dish = {
        id: d.id,
        restaurant_id: d.restaurantId,
        name: d.name,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        diet_class: d.dietClass,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
        price_paise: d.pricePaise,
        prep_minutes: d.prepMinutes,
        rating: d.rating,
      };
      this.dishes.set(d.id, dish);
      const list = this.dishIdsByRestaurant.get(d.restaurantId) ?? [];
      list.push(d.id);
      this.dishIdsByRestaurant.set(d.restaurantId, list);
    }
  }

  // --- users / profiles / tokens -------------------------------------------

  async createUser(input: {
    email: string;
    passwordHash: string | null;
    createdVia: 'signup' | 'eval';
  }): Promise<User> {
    const user: User = {
      id: newId(),
      email: input.email,
      passwordHash: input.passwordHash,
      createdVia: input.createdVia,
      createdAt: new Date(),
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(user.email.toLowerCase(), user.id);
    return user;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    const id = this.usersByEmail.get(email.toLowerCase());
    return id ? (this.users.get(id) ?? null) : null;
  }

  async getUserById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }

  async upsertProfile(userId: string, input: ProfileInput): Promise<Profile> {
    const displayName =
      input.displayName !== undefined
        ? input.displayName
        : (this.profiles.get(userId)?.displayName ?? null);
    const profile: Profile = { userId, ...input, displayName, updatedAt: new Date() };
    this.profiles.set(userId, profile);
    return profile;
  }

  async getProfile(userId: string): Promise<Profile | null> {
    return this.profiles.get(userId) ?? null;
  }

  async getChatState(userId: string, sessionId: string): Promise<unknown | null> {
    const row = this.chatStates.get(sessionId);
    return row && row.userId === userId ? structuredClone(row.state) : null;
  }

  async saveChatState(userId: string, sessionId: string, state: unknown): Promise<boolean> {
    const row = this.chatStates.get(sessionId);
    if (row && row.userId !== userId) return false;
    this.chatStates.set(sessionId, { userId, state: structuredClone(state) });
    return true;
  }

  async createToken(input: {
    userId: string;
    tokenHash: string;
    scope: 'mcp' | 'eval';
    expiresAt: Date | null;
    label?: 'login' | 'assistant';
  }): Promise<ApiToken> {
    const token: ApiToken = {
      id: newId(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      scope: input.scope,
      expiresAt: input.expiresAt,
      revokedAt: null,
      label: input.label ?? null,
      createdAt: new Date(),
    };
    this.tokens.set(token.id, token);
    this.tokensByHash.set(token.tokenHash, token.id);
    return token;
  }

  async getTokenByHash(tokenHash: string): Promise<ApiToken | null> {
    const id = this.tokensByHash.get(tokenHash);
    return id ? (this.tokens.get(id) ?? null) : null;
  }

  async listActiveTokens(userId: string, now: Date): Promise<ApiToken[]> {
    return [...this.tokens.values()]
      .filter(
        (t) =>
          t.userId === userId &&
          t.scope === 'mcp' &&
          !t.revokedAt &&
          (!t.expiresAt || t.expiresAt.getTime() > now.getTime()),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async revokeToken(id: string): Promise<void> {
    const token = this.tokens.get(id);
    if (token) token.revokedAt = new Date();
  }

  // --- forgot password ---------------------------------------------------------

  async createPasswordReset(input: {
    userId: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<PasswordReset> {
    const now = new Date();
    for (const r of this.passwordResets.values())
      if (r.userId === input.userId && !r.usedAt) r.usedAt = now;
    const reset: PasswordReset = {
      id: newId(),
      ...input,
      attempts: 0,
      resetTokenHash: null,
      usedAt: null,
      createdAt: now,
    };
    this.passwordResets.set(reset.id, reset);
    return { ...reset };
  }

  async countPasswordResetsSince(userId: string, since: Date): Promise<number> {
    return [...this.passwordResets.values()].filter(
      (r) => r.userId === userId && r.createdAt.getTime() > since.getTime(),
    ).length;
  }

  async getOpenPasswordReset(userId: string): Promise<PasswordReset | null> {
    const open = [...this.passwordResets.values()]
      .filter((r) => r.userId === userId && !r.usedAt)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    return open ? { ...open } : null;
  }

  async addPasswordResetAttempt(id: string): Promise<number> {
    const r = this.passwordResets.get(id);
    if (!r) return Number.MAX_SAFE_INTEGER;
    r.attempts += 1;
    return r.attempts;
  }

  async markPasswordResetVerified(
    id: string,
    resetTokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const r = this.passwordResets.get(id);
    if (r) Object.assign(r, { resetTokenHash, expiresAt });
  }

  async completePasswordReset(
    resetTokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<string | null> {
    const r = [...this.passwordResets.values()].find(
      (x) =>
        x.resetTokenHash === resetTokenHash && !x.usedAt && x.expiresAt.getTime() > now.getTime(),
    );
    if (!r) return null;
    r.usedAt = now;
    const user = this.users.get(r.userId);
    if (user) user.passwordHash = passwordHash;
    for (const t of this.tokens.values())
      if (t.userId === r.userId && !t.revokedAt) t.revokedAt = now;
    return r.userId;
  }

  // --- catalogue -------------------------------------------------------------

  async listRestaurants(filter: RestaurantSearchFilter): Promise<Restaurant[]> {
    let results = [...this.restaurants.values()];
    if (filter.city) {
      const city = filter.city.trim().toLowerCase();
      results = results.filter((r) => r.city.toLowerCase() === city);
    }
    if (filter.cuisine) {
      const cuisine = filter.cuisine.trim().toLowerCase();
      results = results.filter((r) => r.cuisine.toLowerCase() === cuisine);
    }
    if (filter.query) {
      const q = filter.query.toLowerCase();
      results = results.filter(
        (r) => r.name.toLowerCase().includes(q) || r.cuisine.toLowerCase().includes(q),
      );
    }
    if (filter.maxPriceBand != null)
      results = results.filter((r) => r.price_band <= filter.maxPriceBand!);
    if (filter.minRating != null) results = results.filter((r) => r.rating >= filter.minRating!);
    return results;
  }

  async getRestaurant(id: string): Promise<Restaurant | null> {
    return this.restaurants.get(id) ?? null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<Dish[]> {
    const ids = this.dishIdsByRestaurant.get(restaurantId) ?? [];
    return ids.map((id) => this.dishes.get(id)!).filter(Boolean);
  }

  async getDish(id: string): Promise<Dish | null> {
    return this.dishes.get(id) ?? null;
  }

  async listDishesByIds(ids: string[]): Promise<Dish[]> {
    return ids.map((id) => this.dishes.get(id)).filter((d): d is Dish => Boolean(d));
  }

  // --- cart --------------------------------------------------------------------

  async getActiveCart(userId: string): Promise<CartWithItems | null> {
    const cartId = this.activeCartIdByUser.get(userId);
    if (!cartId) return null;
    return this.getCart(cartId);
  }

  async getOrCreateActiveCart(userId: string, restaurantId: string | null): Promise<CartWithItems> {
    const existing = await this.getActiveCart(userId);
    if (existing) return existing;
    const cart: Cart = {
      id: newId(),
      userId,
      restaurantId,
      status: 'active',
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.carts.set(cart.id, cart);
    this.cartItemIdsByCart.set(cart.id, []);
    this.activeCartIdByUser.set(userId, cart.id);
    return { ...cart, items: [] };
  }

  async setCartRestaurant(cartId: string, restaurantId: string): Promise<void> {
    const cart = this.requireCart(cartId);
    cart.restaurantId = restaurantId;
    cart.version += 1;
    cart.updatedAt = new Date();
  }

  async addOrIncrementCartItem(
    cartId: string,
    dishId: string,
    qty: number,
    unitPricePaise: number,
    notes?: string,
  ): Promise<CartItem> {
    const cart = this.requireCart(cartId);
    const itemIds = this.cartItemIdsByCart.get(cartId) ?? [];
    const existing = itemIds.map((id) => this.cartItems.get(id)!).find((i) => i.dishId === dishId);
    let item: CartItem;
    if (existing) {
      existing.qty += qty; // price snapshot (unitPricePaise) is NOT updated on increment
      if (notes) existing.notes = notes;
      item = existing;
    } else {
      item = { id: newId(), cartId, dishId, qty, unitPricePaise, notes: notes ?? null };
      this.cartItems.set(item.id, item);
      itemIds.push(item.id);
      this.cartItemIdsByCart.set(cartId, itemIds);
    }
    cart.version += 1;
    cart.updatedAt = new Date();
    return item;
  }

  async setCartItemQty(cartId: string, itemId: string, qty: number): Promise<CartItem | null> {
    const item = this.cartItems.get(itemId);
    if (!item || item.cartId !== cartId) return null;
    item.qty = qty;
    const cart = this.requireCart(cartId);
    cart.version += 1;
    cart.updatedAt = new Date();
    return item;
  }

  async removeCartItem(cartId: string, itemId: string): Promise<void> {
    const item = this.cartItems.get(itemId);
    if (!item || item.cartId !== cartId) return;
    this.cartItems.delete(itemId);
    const itemIds = (this.cartItemIdsByCart.get(cartId) ?? []).filter((id) => id !== itemId);
    this.cartItemIdsByCart.set(cartId, itemIds);
    const cart = this.requireCart(cartId);
    cart.version += 1;
    cart.updatedAt = new Date();
    if (itemIds.length === 0) cart.restaurantId = null; // free the cart to start a new restaurant
  }

  async clearCart(cartId: string): Promise<void> {
    const itemIds = this.cartItemIdsByCart.get(cartId) ?? [];
    for (const id of itemIds) this.cartItems.delete(id);
    this.cartItemIdsByCart.set(cartId, []);
    const cart = this.requireCart(cartId);
    cart.restaurantId = null;
    cart.version += 1;
    cart.updatedAt = new Date();
  }

  async markCartOrdered(cartId: string): Promise<void> {
    const cart = this.requireCart(cartId);
    cart.status = 'ordered';
    cart.updatedAt = new Date();
    if (this.activeCartIdByUser.get(cart.userId) === cartId)
      this.activeCartIdByUser.delete(cart.userId);
  }

  async getCart(cartId: string): Promise<CartWithItems | null> {
    const cart = this.carts.get(cartId);
    if (!cart) return null;
    const itemIds = this.cartItemIdsByCart.get(cartId) ?? [];
    const items = itemIds.map((id) => this.cartItems.get(id)!).filter(Boolean);
    return { ...cart, items };
  }

  private requireCart(cartId: string): Cart {
    const cart = this.carts.get(cartId);
    if (!cart) throw new Error(`MemoryRepository: cart ${cartId} does not exist`);
    return cart;
  }

  // --- order preview / confirmation -------------------------------------------

  async createOrderPreview(input: Omit<OrderPreview, 'createdAt'>): Promise<OrderPreview> {
    const preview: OrderPreview = { ...input, createdAt: new Date() };
    this.orderPreviews.set(preview.confirmation_id, preview);
    return preview;
  }

  async getOrderPreview(confirmationId: string): Promise<OrderPreview | null> {
    return this.orderPreviews.get(confirmationId) ?? null;
  }

  async consumeOrderPreview(confirmationId: string): Promise<void> {
    const preview = this.orderPreviews.get(confirmationId);
    if (preview) preview.consumed_at = new Date();
  }

  // --- orders ------------------------------------------------------------------

  async placeOrder<E>(input: {
    confirmationId: string;
    userId: string;
    placedAt: Date;
    decide: (state: PlaceOrderState) => PlaceOrderDecision<E>;
  }): Promise<PlaceOrderResult<E>> {
    // No await between the reads below and the writes: in a single Node process that
    // makes this whole method atomic, the in-memory equivalent of the SQL transaction.
    const existingOrderId = this.orderIdByIdempotencyKey.get(input.confirmationId);
    if (existingOrderId) return { outcome: 'replay', order: this.orders.get(existingOrderId)! };

    const preview = this.orderPreviews.get(input.confirmationId) ?? null;
    const cart = this.activeCartSync(input.userId);
    const decision = input.decide({
      preview: preview ? { ...preview } : null,
      cart: cart ? { ...cart, items: cart.items.map((i) => ({ ...i })) } : null,
    });
    if (!decision.ok) return { outcome: 'rejected', error: decision.error };
    if (!preview || !cart) {
      throw new Error('MemoryRepository.placeOrder: decide approved without a preview and cart');
    }

    for (const p of this.orderPreviews.values()) {
      if (p.cart_id === cart.id && !p.consumed_at) p.consumed_at = input.placedAt;
    }
    preview.consumed_at = input.placedAt;

    const { plan } = decision;
    const order: Order = {
      id: newId(),
      userId: input.userId,
      restaurantId: plan.restaurantId,
      items: plan.items,
      totalPaise: plan.totalPaise,
      prepMinutes: plan.prepMinutes,
      etaMinutes: plan.etaMinutes,
      placedAt: input.placedAt,
      cancelledAt: null,
      cancelReason: null,
      idempotencyKey: input.confirmationId,
    };
    this.orders.set(order.id, order);
    this.orderIdByIdempotencyKey.set(input.confirmationId, order.id);
    const userOrders = this.orderIdsByUser.get(input.userId) ?? [];
    userOrders.unshift(order.id);
    this.orderIdsByUser.set(input.userId, userOrders);
    this.orderEventsByOrder.set(order.id, [
      { id: newId(), orderId: order.id, status: 'PLACED', at: input.placedAt },
    ]);

    const cartRow = this.requireCart(cart.id);
    cartRow.status = 'ordered';
    cartRow.updatedAt = new Date();
    if (this.activeCartIdByUser.get(cartRow.userId) === cart.id)
      this.activeCartIdByUser.delete(cartRow.userId);

    return { outcome: 'placed', order };
  }

  private activeCartSync(userId: string): CartWithItems | null {
    const cartId = this.activeCartIdByUser.get(userId);
    const cart = cartId ? this.carts.get(cartId) : undefined;
    if (!cart) return null;
    const items = (this.cartItemIdsByCart.get(cart.id) ?? [])
      .map((id) => this.cartItems.get(id)!)
      .filter(Boolean);
    return { ...cart, items };
  }

  async createOrder(input: Omit<Order, 'placedAt'> & { placedAt?: Date }): Promise<Order> {
    const order: Order = { ...input, placedAt: input.placedAt ?? new Date() };
    this.orders.set(order.id, order);
    this.orderIdByIdempotencyKey.set(order.idempotencyKey, order.id);
    const userOrders = this.orderIdsByUser.get(order.userId) ?? [];
    userOrders.unshift(order.id);
    this.orderIdsByUser.set(order.userId, userOrders);
    return order;
  }

  async getOrder(id: string): Promise<Order | null> {
    return this.orders.get(id) ?? null;
  }

  async getOrderByIdempotencyKey(idempotencyKey: string): Promise<Order | null> {
    const id = this.orderIdByIdempotencyKey.get(idempotencyKey);
    return id ? (this.orders.get(id) ?? null) : null;
  }

  async listOrdersByUser(userId: string, limit?: number): Promise<Order[]> {
    const ids = this.orderIdsByUser.get(userId) ?? [];
    const orders = ids
      .map((id) => this.orders.get(id)!)
      .filter(Boolean)
      // stable sort: ties keep insertion order (newest first)
      .sort((a, b) => b.placedAt.getTime() - a.placedAt.getTime());
    return limit ? orders.slice(0, limit) : orders;
  }

  async listRecentOrders(userId: string, limit: number): Promise<RecentOrder[]> {
    const orders = await this.listOrdersByUser(userId, limit);
    return Promise.all(
      orders.map(async (o) => ({
        ...o,
        restaurantName: (await this.getRestaurant(o.restaurantId))?.name ?? o.restaurantId,
      })),
    );
  }

  async cancelOrder(
    id: string,
    reason: string | undefined,
    cancelledAt: Date,
  ): Promise<Order | null> {
    const order = this.orders.get(id);
    if (!order || order.cancelledAt) return null;
    order.cancelledAt = cancelledAt;
    order.cancelReason = reason ?? null;
    const events = this.orderEventsByOrder.get(id) ?? [];
    events.push({ id: newId(), orderId: id, status: 'CANCELLED', at: cancelledAt });
    this.orderEventsByOrder.set(id, events);
    return order;
  }

  async appendOrderEvent(orderId: string, status: OrderEvent['status'], at: Date): Promise<void> {
    const events = this.orderEventsByOrder.get(orderId) ?? [];
    events.push({ id: newId(), orderId, status, at });
    this.orderEventsByOrder.set(orderId, events);
  }

  async listOrderEvents(orderId: string): Promise<OrderEvent[]> {
    return [...(this.orderEventsByOrder.get(orderId) ?? [])];
  }

  // --- guardrail audit log --------------------------------------------------------

  async logGuardrailEvent(input: Omit<GuardrailEvent, 'id' | 'at'> & { at?: Date }): Promise<void> {
    this.guardrailEvents.push({ id: newId(), at: input.at ?? new Date(), ...input });
  }

  /** Test/debug helper, not part of the Repository interface: read back everything logged. */
  getGuardrailEventsForTesting(): GuardrailEvent[] {
    return [...this.guardrailEvents];
  }
}
