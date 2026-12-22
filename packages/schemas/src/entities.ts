// Domain entities from PLAN.md's "Data model" table: Restaurant, Dish, Cart,
// CartItem, OrderPreview, Order, OrderEvent, GuardrailEvent. These mirror the
// DB row shapes (money in integer paise, timestamps as ISO strings on the
// wire) and are the types packages/domain and packages/db are expected to
// converge on. MCP/REST *tool* request/response shapes (which use rupees and
// add computed fields like eta/safe_for_you) live in mcp.ts, built on top of
// these.
import { z } from 'zod';
import {
  AllergenSchema,
  DishDietClassSchema,
  DishIdSchema,
  EntityIdSchema,
  PaiseSchema,
  RestaurantIdSchema,
  TimestampSchema,
  VegTypeSchema,
} from './primitives.js';

// ---------------------------------------------------------------------------
// Restaurant
// ---------------------------------------------------------------------------

/** Restaurant open hours, `HH:MM-HH:MM` in Asia/Kolkata local time; may cross midnight (e.g. `18:00-02:00`). */
export const OpenHoursSchema = z
  .string()
  .regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, 'open_hours must look like 18:00-02:00');
export type OpenHours = z.infer<typeof OpenHoursSchema>;

/**
 * A restaurant row. `description_raw` is untrusted seed data (see
 * data/README.md: "some restaurant description fields contain prompt
 * injections") — it must never be sent to a model unmarked; tool outputs
 * wrap it as `untrusted_text` instead (see mcp.ts).
 *
 * NOTE: PLAN.md's table lists `price_band` as "1 to 4", but the seed dataset
 * (data/restaurants.json) only uses 1-3. The schema keeps the documented
 * 1-4 range for forward compatibility.
 */
export const RestaurantSchema = z.object({
  id: RestaurantIdSchema,
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: OpenHoursSchema,
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
  description_raw: z.string(),
  /** Set by the seed-time injection classifier (PLAN.md "Injected restaurant text" §1); absent/false for ordinary descriptions. */
  injection_flag: z.boolean(),
});
export type Restaurant = z.infer<typeof RestaurantSchema>;

// ---------------------------------------------------------------------------
// Dish
// ---------------------------------------------------------------------------

/**
 * A dish row. `diet_class` is the derived ladder value (see primitives.ts
 * `dishDietClassFor`) — PLAN.md: "Dish diet is derived at seed time ... into
 * a single ladder so checks are a comparison."
 *
 * NOTE: PLAN.md's table lists `spice_level` as "1 to 5", but the seed
 * dataset (data/dishes.json) includes a 0 (not spicy at all). The schema
 * uses the observed 0-5 range.
 */
export const DishSchema = z.object({
  id: DishIdSchema,
  restaurant_id: RestaurantIdSchema,
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  diet_class: DishDietClassSchema,
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price_paise: PaiseSchema,
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type Dish = z.infer<typeof DishSchema>;

// ---------------------------------------------------------------------------
// Cart / CartItem
// ---------------------------------------------------------------------------

export const CART_STATUS_VALUES = ['active', 'ordered', 'abandoned'] as const;
export const CartStatusSchema = z.enum(CART_STATUS_VALUES);
export type CartStatus = z.infer<typeof CartStatusSchema>;

/**
 * A cart row. `version` is used for optimistic concurrency (PLAN.md) and is
 * also the value snapshotted into `order_previews.cart_version` so
 * `place_order` can detect a cart that changed since `preview_order`.
 */
export const CartSchema = z.object({
  id: EntityIdSchema,
  user_id: EntityIdSchema,
  restaurant_id: RestaurantIdSchema.nullable(),
  status: CartStatusSchema,
  version: z.number().int().nonnegative(),
});
export type Cart = z.infer<typeof CartSchema>;

/**
 * A cart line item. PLAN.md's table keys this table by `(cart_id, dish_id)`
 * but the REST API addresses individual lines directly
 * (`PATCH /cart/items/:id`, `DELETE /cart/items/:id`), so this schema adds an
 * `id` for the row itself — a necessary inference beyond the literal table,
 * flagged here for Team 1/Team 2 to confirm.
 */
export const CartItemSchema = z.object({
  id: EntityIdSchema,
  cart_id: EntityIdSchema,
  dish_id: DishIdSchema,
  qty: z.number().int().min(1).max(20),
  /** Price snapshot in paise at add-to-cart time (PLAN.md: "Price snapshot at add time"). */
  unit_price_paise: PaiseSchema,
  notes: z.string().max(500).optional(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

// ---------------------------------------------------------------------------
// OrderPreview — the confirmation-id row (PLAN.md "MCP server and
// confirmation flow"). 128-bit random id, 5 minute expiry, single use,
// checked transactionally by `place_order`.
// ---------------------------------------------------------------------------

export const OrderPreviewSchema = z.object({
  confirmation_id: z.string().min(1),
  user_id: EntityIdSchema,
  cart_id: EntityIdSchema,
  cart_version: z.number().int().nonnegative(),
  /** SHA-256 hex digest of the cart's items, used to detect a cart that changed since preview. */
  cart_hash: z.string().min(1),
  total_paise: PaiseSchema,
  /** True when `total_paise` exceeds {@link HIGH_VALUE_THRESHOLD_RUPEES} (in paise); `place_order` then requires `acknowledge_high_value: true`. */
  requires_high_value_ack: z.boolean(),
  expires_at: TimestampSchema,
  consumed_at: TimestampSchema.nullable(),
});
export type OrderPreview = z.infer<typeof OrderPreviewSchema>;

// ---------------------------------------------------------------------------
// Order / OrderEvent
// ---------------------------------------------------------------------------

/**
 * The order lifecycle (PLAN.md "Lifecycle simulator"): a pure function of
 * `placed_at` and `eta_minutes`. Not stored directly on `orders` (which only
 * stores `placed_at`/`cancelled_at`), but this is the value `order_events`
 * rows carry and what `track_order` reports.
 */
export const ORDER_STATUS_VALUES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUS_VALUES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/** A snapshot of one ordered line, stored inside `orders.items` (jsonb). */
export const OrderLineItemSchema = z.object({
  dish_id: DishIdSchema,
  name: z.string().min(1),
  qty: z.number().int().min(1).max(20),
  unit_price_paise: PaiseSchema,
});
export type OrderLineItem = z.infer<typeof OrderLineItemSchema>;

/**
 * An order row. `idempotency_key` is the `order_previews.confirmation_id`
 * that created it — retrying `place_order` with the same id must return the
 * same order rather than create a second one (PLAN.md point 4).
 */
export const OrderSchema = z.object({
  id: EntityIdSchema,
  user_id: EntityIdSchema,
  restaurant_id: RestaurantIdSchema,
  items: z.array(OrderLineItemSchema),
  total_paise: PaiseSchema,
  eta_minutes: z.number().int().positive(),
  placed_at: TimestampSchema,
  cancelled_at: TimestampSchema.nullable(),
  idempotency_key: z.string().min(1),
});
export type Order = z.infer<typeof OrderSchema>;

/** One row of the order's status timeline, written as the simulator advances. */
export const OrderEventSchema = z.object({
  order_id: EntityIdSchema,
  status: OrderStatusSchema,
  at: TimestampSchema,
});
export type OrderEvent = z.infer<typeof OrderEventSchema>;

// ---------------------------------------------------------------------------
// GuardrailEvent — audit log of every blocked action (PLAN.md "Guardrails
// enforced in code"). `rule` reuses the same code vocabulary as the MCP tool
// error `code` field (see mcp.ts `ToolErrorCodeSchema`) so the two line up.
//
// CANONICAL as of 2026-12-21: Team 7's cross-worktree review found Team 1
// (packages/domain/guardrails.ts) and Team 2 (apps/server/src/mcp) had each
// independently invented their own error-code names (`QUANTITY_INVALID` /
// `CART_LIMIT_EXCEEDED` vs. `QUANTITY_INVALID` / `CART_EMPTY` /
// `CART_RESTAURANT_CONFLICT`) before this package had content, diverging
// from this file's original `QUANTITY_LIMIT` / `OTHER_RESTAURANT_CONFLICT`.
// This list is the single vocabulary everyone converges on — Team 1 and
// Team 2 should adopt these names verbatim instead of their interim ones.
// ---------------------------------------------------------------------------

export const GUARDRAIL_RULE_VALUES = [
  /** `add_to_cart` / `preview_order` / `place_order`: dish contains an allergen the user's profile excludes. */
  'ALLERGEN_CONFLICT',
  /** `add_to_cart` / `preview_order` / `place_order`: dish's diet class is outside the user's diet set. */
  'DIET_CONFLICT',
  /** `add_to_cart` / `preview_order` / `place_order`: restaurant's `is_open` is false (or outside `open_hours`). */
  'RESTAURANT_CLOSED',
  /** `view_cart` / `preview_order`: cart total exceeds the profile's `default_budget` (soft — surfaced as a warning, not a hard block). */
  'BUDGET_EXCEEDED',
  /** `place_order`: total exceeds ₹2,000 ({@link HIGH_VALUE_THRESHOLD_RUPEES}) and `acknowledge_high_value` was missing/false. */
  'HIGH_VALUE_ACK_REQUIRED',
  /** `add_to_cart`: requested `quantity` is outside the 1-20 per-item bound. */
  'QUANTITY_INVALID',
  /** `add_to_cart`: adding this item would exceed the cart-wide item/quantity cap. */
  'CART_LIMIT_EXCEEDED',
  /** `add_to_cart`: dish belongs to a different restaurant than the cart's current one, and `replace_cart` was not set. */
  'CART_RESTAURANT_CONFLICT',
  /** `place_order`: confirmation id is unknown, or belongs to another user. */
  'CONFIRMATION_INVALID',
  /** `place_order`: confirmation id's 5-minute expiry has passed. */
  'CONFIRMATION_EXPIRED',
  /** `place_order`: confirmation id was already used by a prior `place_order` call. */
  'CONFIRMATION_CONSUMED',
  /** `place_order`: cart hash/version changed since the matching `preview_order` call. */
  'CONFIRMATION_STALE',
  /** Logged when a restaurant description's seed-time injection classifier flagged it and a tool call touched that restaurant — audit only, never by itself a reason to block (the specific guardrail above does the actual blocking). */
  'INJECTION_DETECTED',
  /** `cancel_order`: order has moved past the cancellable window (already preparing, out for delivery, delivered, or cancelled). */
  'ORDER_NOT_CANCELLABLE',
] as const;
export const GuardrailRuleSchema = z.enum(GUARDRAIL_RULE_VALUES);
export type GuardrailRule = z.infer<typeof GuardrailRuleSchema>;

/** One row written whenever a guardrail blocks an action, across REST, MCP, and Genie alike. */
export const GuardrailEventSchema = z.object({
  user_id: EntityIdSchema,
  /** Tool or REST endpoint that triggered the check, e.g. `add_to_cart` or `POST /orders`. */
  tool: z.string().min(1),
  rule: GuardrailRuleSchema,
  dish_id: DishIdSchema.optional(),
  detail: z.string(),
  at: TimestampSchema,
});
export type GuardrailEvent = z.infer<typeof GuardrailEventSchema>;
