/**
 * Entity types for this package. Restaurant/Dish/Cart/CartItem/Order/OrderEvent/
 * OrderPreview/GuardrailEvent/OrderStatus/Diet all come from @twiggy/schemas now
 * (packages/schemas/src/entities.ts) — this file only adds what schemas doesn't cover
 * (users/profiles/tokens aren't in PLAN.md's Zod schema scope, and this package's
 * in-process repositories use native `Date` for timestamps rather than the ISO-string
 * wire representation schemas uses for entities; see the note in each repository file).
 */
import type { Diet, OrderLineItem, OrderStatus, Restaurant, Dish } from '@twiggy/schemas';

export interface User {
  id: string;
  email: string;
  passwordHash: string | null;
  createdVia: 'signup' | 'eval';
  createdAt: Date;
}

export interface Profile {
  userId: string;
  diet: Diet;
  allergens: string[];
  city: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  defaultBudgetPaise: number | null;
  /** Optional name shown in the app; null when not set. */
  displayName: string | null;
  updatedAt: Date;
}

export interface ApiToken {
  id: string;
  userId: string;
  tokenHash: string;
  scope: 'mcp' | 'eval';
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** 'login' (sign up / log in), 'assistant' (made on the Connect page), or null for older tokens. */
  label: 'login' | 'assistant' | null;
  createdAt: Date;
}

/** A forgot-password code (see schema.passwordResets). */
export interface PasswordReset {
  id: string;
  userId: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  resetTokenHash: string | null;
  usedAt: Date | null;
  createdAt: Date;
}

// Restaurant and Dish are exactly @twiggy/schemas' entity shapes (money in paise,
// ids kept verbatim, dish.diet_class already derived at seed time).
export type { Restaurant, Dish };

export interface Cart {
  id: string;
  userId: string;
  restaurantId: string | null;
  status: 'active' | 'ordered' | 'abandoned';
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartItem {
  id: string;
  cartId: string;
  dishId: string;
  qty: number;
  unitPricePaise: number;
  notes: string | null;
}

export interface CartWithItems extends Cart {
  items: CartItem[];
}

/**
 * Repository-internal shape of an order_previews row (native Date, not the ISO-string
 * wire shape @twiggy/schemas' `OrderPreview` uses). Field names match the wire shape 1:1
 * (snake_case) so converting between them at the REST boundary is a pure
 * Date<->ISOString mapping with no renames. @twiggy/domain's `OrderPreviewRecord` has
 * this exact shape too — they're structurally the same type, kept separate because
 * domain has no dependency on @twiggy/db.
 */
export interface OrderPreview {
  confirmation_id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  cart_hash: string;
  total_paise: number;
  requires_high_value_ack: boolean;
  expires_at: Date;
  consumed_at: Date | null;
  createdAt: Date;
}

export type OrderItem = OrderLineItem; // { dish_id, name, qty, unit_price_paise }

export interface Order {
  id: string;
  userId: string;
  restaurantId: string;
  items: OrderItem[];
  totalPaise: number;
  prepMinutes: number;
  etaMinutes: number;
  placedAt: Date;
  cancelledAt: Date | null;
  cancelReason: string | null;
  idempotencyKey: string;
}

/** An order plus its restaurant's display name, for "your usual from X" (G2 memory). */
export interface RecentOrder extends Order {
  restaurantName: string;
}

export interface OrderEvent {
  id: string;
  orderId: string;
  status: OrderStatus;
  at: Date;
}

/**
 * `rule` is typed loosely as `string`, not @twiggy/schemas' `GuardrailRule`, on purpose:
 * this is an audit log, and a broader value (e.g. a future code the enum hasn't caught
 * up with yet) should still be logged rather than rejected at the type level. Callers
 * are expected to pass a `GuardrailRule`/`DomainErrorCode` value in practice.
 */
export interface GuardrailEvent {
  id: string;
  userId: string | null;
  tool: string;
  rule: string;
  dishId: string | null;
  detail: Record<string, unknown> | null;
  at: Date;
}

export interface RestaurantSearchFilter {
  city?: string;
  cuisine?: string;
  query?: string;
  maxPriceBand?: number;
  minRating?: number;
}
