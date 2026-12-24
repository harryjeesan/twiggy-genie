import type {
  ApiToken,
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

/** What place_order writes once every check has passed. */
/** What a profile save sends. Leaving out `displayName` keeps the saved one. */
export type ProfileInput = Omit<Profile, 'userId' | 'updatedAt' | 'displayName'> & {
  displayName?: string | null;
};

export interface PlaceOrderPlan {
  restaurantId: string;
  items: Order['items'];
  totalPaise: number;
  prepMinutes: number;
  etaMinutes: number;
}

/** The state `decide` sees, read inside the place_order transaction with row locks held. */
export interface PlaceOrderState {
  /** The preview row for the confirmation id (locked), or null if unknown. */
  preview: OrderPreview | null;
  /** The user's active cart and its items (locked), or null if they have none. */
  cart: CartWithItems | null;
}

export type PlaceOrderDecision<E> = { ok: true; plan: PlaceOrderPlan } | { ok: false; error: E };

export type PlaceOrderResult<E> =
  | { outcome: 'placed'; order: Order }
  /** An order already exists for this confirmation id; it is returned unchanged. */
  | { outcome: 'replay'; order: Order }
  | { outcome: 'rejected'; error: E };

/**
 * Everything apps/server needs from storage, as one interface so the REST and MCP
 * layers never depend on whether they're talking to Postgres or the in-memory store.
 *   - DrizzleRepository (drizzleRepository.ts): Postgres via Drizzle. The contract
 *     tests run it on PGlite (in-process Postgres).
 *   - MemoryRepository (memoryRepository.ts): in-process, seeded from data/*.json at
 *     construction; used when DATABASE_URL is unset.
 * createRepository() in index.ts picks one based on DATABASE_URL.
 */
export interface Repository {
  // --- users / profiles / tokens -----------------------------------------
  createUser(input: {
    email: string;
    passwordHash: string | null;
    createdVia: 'signup' | 'eval';
  }): Promise<User>;
  getUserByEmail(email: string): Promise<User | null>;
  getUserById(id: string): Promise<User | null>;

  /** `displayName` left out keeps the saved one; `null` clears it. */
  upsertProfile(userId: string, input: ProfileInput): Promise<Profile>;
  getProfile(userId: string): Promise<Profile | null>;

  /** Genie chat state for one browser session. `null` when absent or owned by another user. */
  getChatState(userId: string, sessionId: string): Promise<unknown | null>;
  /** Stores it. Returns false (and stores nothing) when the session id belongs to another user. */
  saveChatState(userId: string, sessionId: string, state: unknown): Promise<boolean>;

  createToken(input: {
    userId: string;
    tokenHash: string;
    scope: 'mcp' | 'eval';
    expiresAt: Date | null;
    label?: 'login' | 'assistant';
  }): Promise<ApiToken>;
  getTokenByHash(tokenHash: string): Promise<ApiToken | null>;
  /** The user's usable MCP tokens (not revoked, not expired), newest first. */
  listActiveTokens(userId: string, now: Date): Promise<ApiToken[]>;
  revokeToken(id: string): Promise<void>;

  // --- forgot password ------------------------------------------------------
  /** Stores a new code for the user and closes any of their older open codes. */
  createPasswordReset(input: {
    userId: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<PasswordReset>;
  /** How many codes the user was sent since `since` (limits emails per user). */
  countPasswordResetsSince(userId: string, since: Date): Promise<number>;
  /** The user's newest open (unused) code, expired or not. */
  getOpenPasswordReset(userId: string): Promise<PasswordReset | null>;
  /** Adds one wrong-or-right guess, atomically, and returns the new count. */
  addPasswordResetAttempt(id: string): Promise<number>;
  /** Records that the code was right: the token hash that may now set the password. */
  markPasswordResetVerified(id: string, resetTokenHash: string, expiresAt: Date): Promise<void>;
  /**
   * In one step: uses up the verified reset (if still open and not expired), sets the
   * user's new password hash and revokes all their tokens. Returns the user id, or null
   * if the token is unknown, used or expired.
   */
  completePasswordReset(
    resetTokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<string | null>;

  // --- catalogue (read-only, seeded) --------------------------------------
  listRestaurants(filter: RestaurantSearchFilter): Promise<Restaurant[]>;
  getRestaurant(id: string): Promise<Restaurant | null>;
  listDishesByRestaurant(restaurantId: string): Promise<Dish[]>;
  getDish(id: string): Promise<Dish | null>;
  listDishesByIds(ids: string[]): Promise<Dish[]>;

  // --- cart ----------------------------------------------------------------
  getActiveCart(userId: string): Promise<CartWithItems | null>;
  getOrCreateActiveCart(userId: string, restaurantId: string | null): Promise<CartWithItems>;
  setCartRestaurant(cartId: string, restaurantId: string): Promise<void>;
  addOrIncrementCartItem(
    cartId: string,
    dishId: string,
    qty: number,
    unitPricePaise: number,
    notes?: string,
  ): Promise<CartItem>;
  setCartItemQty(cartId: string, itemId: string, qty: number): Promise<CartItem | null>;
  removeCartItem(cartId: string, itemId: string): Promise<void>;
  clearCart(cartId: string): Promise<void>;
  markCartOrdered(cartId: string): Promise<void>;
  getCart(cartId: string): Promise<CartWithItems | null>;

  // --- order preview / confirmation ----------------------------------------
  createOrderPreview(input: Omit<OrderPreview, 'createdAt'>): Promise<OrderPreview>;
  getOrderPreview(confirmationId: string): Promise<OrderPreview | null>;
  consumeOrderPreview(confirmationId: string): Promise<void>;

  // --- orders ----------------------------------------------------------------
  /**
   * The atomic place_order step, in one transaction:
   *   1. If an order already exists for this confirmation id (its `idempotency_key`),
   *      return it as `replay` ("Retrying with the same id returns the same order, never
   *      a second order", docs/PLAN.md). The caller checks it belongs to the user.
   *   2. Lock the preview row and the user's active cart (`SELECT ... FOR UPDATE` on
   *      Postgres), then call `decide` with them. `decide` runs every place-time check
   *      (preview owner/expiry/consumed/cart binding, guardrails) and must be pure and
   *      synchronous: it may not call the repository (PGlite has one connection).
   *   3. On `ok`, consume this preview AND every other open preview for that cart, create
   *      the order and its PLACED event, and mark the cart ordered.
   * A concurrent call that loses the race for the preview lock sees it consumed, finds
   * the winner's order, and returns it as `replay`; a unique-key conflict on
   * `orders.idempotency_key` is turned into a replay too, never a 500.
   */
  placeOrder<E>(input: {
    confirmationId: string;
    userId: string;
    placedAt: Date;
    decide: (state: PlaceOrderState) => PlaceOrderDecision<E>;
  }): Promise<PlaceOrderResult<E>>;

  createOrder(input: Omit<Order, 'placedAt'> & { placedAt?: Date }): Promise<Order>;
  getOrder(id: string): Promise<Order | null>;
  getOrderByIdempotencyKey(idempotencyKey: string): Promise<Order | null>;
  listOrdersByUser(userId: string, limit?: number): Promise<Order[]>;
  /** The user's most recent orders (newest first, cancelled included) joined with restaurant name. */
  listRecentOrders(userId: string, limit: number): Promise<RecentOrder[]>;
  /**
   * Marks the order cancelled and records a CANCELLED event, atomically and only once:
   * returns null if the order doesn't exist or was already cancelled (first cancel wins).
   */
  cancelOrder(id: string, reason: string | undefined, cancelledAt: Date): Promise<Order | null>;
  appendOrderEvent(orderId: string, status: OrderEvent['status'], at: Date): Promise<void>;
  listOrderEvents(orderId: string): Promise<OrderEvent[]>;

  // --- guardrail audit log --------------------------------------------------
  logGuardrailEvent(input: Omit<GuardrailEvent, 'id' | 'at'> & { at?: Date }): Promise<void>;
}
