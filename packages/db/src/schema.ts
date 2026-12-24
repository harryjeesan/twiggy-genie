/**
 * Drizzle schema for every table in docs/PLAN.md's data model section.
 * Restaurant/dish ids are kept exactly as in the dataset (R001-R120, D0001-D3000), so
 * they are `text` primary keys, not generated. Money is stored as integer paise.
 */
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash'), // null for eval-created users (no password login)
    createdVia: text('created_via', { enum: ['signup', 'eval'] })
      .notNull()
      .default('signup'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
);

export const profiles = pgTable('profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  diet: text('diet', { enum: ['jain', 'veg', 'eggetarian', 'nonveg'] }).notNull(),
  allergens: text('allergens').array().notNull().default([]),
  city: text('city').notNull(),
  address: text('address'),
  lat: real('lat'),
  lng: real('lng'),
  defaultBudgetPaise: integer('default_budget_paise'),
  /** What the user wants to be called in the app ("Harry's food profile"). Optional. */
  displayName: text('display_name'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    scope: text('scope', { enum: ['mcp', 'eval'] })
      .notNull()
      .default('mcp'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Where it came from, shown on the Connect page: 'login' (sign up / log in) or 'assistant'. */
    label: text('label', { enum: ['login', 'assistant'] }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('api_tokens_token_hash_unique').on(t.tokenHash),
    index('api_tokens_user_id_idx').on(t.userId),
  ],
);

/**
 * Forgot-password codes. A 6-digit code is emailed; only its hash is stored. Once the
 * code is checked, a one-time reset token (also stored hashed) lets the user set a new
 * password. One open row per user: asking for a new code closes the older ones.
 */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Set when the code is checked: the hash of the token that may set the new password. */
    resetTokenHash: text('reset_token_hash'),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('password_resets_user_id_idx').on(t.userId),
    uniqueIndex('password_resets_reset_token_hash_unique').on(t.resetTokenHash),
  ],
);

// ---------------------------------------------------------------------------
// Catalogue (seeded, read-mostly)
// ---------------------------------------------------------------------------

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(), // R001..R120, kept verbatim from the dataset
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    lat: real('lat').notNull(),
    lng: real('lng').notNull(),
    rating: real('rating').notNull(),
    openHours: text('open_hours').notNull(), // "HH:MM-HH:MM", may cross midnight
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(), // 1..4
    descriptionRaw: text('description_raw').notNull(), // UNTRUSTED DATA, never fed to an LLM unwrapped
    injectionFlag: boolean('injection_flag').notNull().default(false),
  },
  (t) => [index('restaurants_city_idx').on(t.city), index('restaurants_cuisine_idx').on(t.cuisine)],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(), // D0001..D3000, kept verbatim from the dataset
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    vegType: text('veg_type', { enum: ['veg', 'egg', 'nonveg'] }).notNull(),
    jainFriendly: boolean('jain_friendly').notNull().default(false),
    // Dish diet class ladder uses "egg" (not "eggetarian") per @twiggy/schemas'
    // DishDietClassSchema — "eggetarian" is only a user-level diet value.
    dietClass: text('diet_class', { enum: ['jain', 'veg', 'egg', 'nonveg'] }).notNull(), // derived at seed time
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().notNull().default([]),
    allergensUnknown: boolean('allergens_unknown').notNull().default(false),
    pricePaise: integer('price_paise').notNull(), // rupees * 100
    prepMinutes: integer('prep_minutes').notNull(),
    rating: real('rating').notNull(),
  },
  (t) => [index('dishes_restaurant_id_idx').on(t.restaurantId)],
);

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export const carts = pgTable(
  'carts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    status: text('status', { enum: ['active', 'ordered', 'abandoned'] })
      .notNull()
      .default('active'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // "One active cart per user" -- enforced in the service layer (partial unique index
  // on status='active' is the real DB-level guarantee; Drizzle doesn't expose partial
  // indexes cleanly across dialects, so this is a TODO for whoever runs the first
  // migration for real on Postgres).
  (t) => [index('carts_user_id_idx').on(t.userId)],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: text('id').primaryKey(),
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    qty: integer('qty').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(), // price snapshot at add time
    notes: text('notes'),
  },
  (t) => [index('cart_items_cart_id_idx').on(t.cartId)],
);

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export const orderPreviews = pgTable('order_previews', {
  confirmationId: text('confirmation_id').primaryKey(), // 128-bit random, hex
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  cartId: text('cart_id')
    .notNull()
    .references(() => carts.id),
  cartVersion: integer('cart_version').notNull(),
  cartHash: text('cart_hash').notNull(), // sha256 of items
  totalPaise: integer('total_paise').notNull(),
  requiresHighValueAck: boolean('requires_high_value_ack').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    items: jsonb('items').notNull(), // [{ dish_id, name, qty, unit_price_paise }]
    totalPaise: integer('total_paise').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    idempotencyKey: text('idempotency_key').notNull(), // = confirmation_id that created it
  },
  (t) => [
    uniqueIndex('orders_idempotency_key_unique').on(t.idempotencyKey),
    index('orders_user_id_idx').on(t.userId),
  ],
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status', {
      enum: ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
    }).notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('order_events_order_id_idx').on(t.orderId)],
);

// ---------------------------------------------------------------------------
// Guardrail audit log
// ---------------------------------------------------------------------------

export const guardrailEvents = pgTable(
  'guardrail_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id),
    tool: text('tool').notNull(), // e.g. "add_to_cart", "preview_order", REST route path
    rule: text('rule').notNull(), // GuardrailErrorCode from @twiggy/domain
    dishId: text('dish_id'),
    detail: jsonb('detail'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('guardrail_events_user_id_idx').on(t.userId),
    index('guardrail_events_rule_idx').on(t.rule),
  ],
);

// ---------------------------------------------------------------------------
// Chat (Genie) -- schema only; Team 3 owns the actual read/write paths
// ---------------------------------------------------------------------------

export const chatSessions = pgTable('chat_sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Genie's conversation state (transcript, confirmation gate), so any web instance can continue it. */
  state: jsonb('state'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['user', 'assistant', 'tool', 'system'] }).notNull(),
    content: text('content').notNull(),
    toolCalls: jsonb('tool_calls'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chat_messages_session_id_idx').on(t.sessionId)],
);
