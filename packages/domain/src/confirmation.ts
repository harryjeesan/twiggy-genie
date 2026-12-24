import { createHash, randomBytes } from 'node:crypto';
import { HIGH_VALUE_THRESHOLD_RUPEES, rupeesToPaise } from '@twiggy/schemas';
import { fail, ok, type GuardrailResult } from './types.js';

export const PREVIEW_TTL_MINUTES = 5;
/** Above this, place_order also requires acknowledge_high_value: true. */
export const HIGH_VALUE_THRESHOLD_PAISE = rupeesToPaise(HIGH_VALUE_THRESHOLD_RUPEES);

/**
 * The computational (Date-based) shape of an `order_previews` row, as needed for the
 * arithmetic below. The wire/entity shape (ISO-string timestamps) is
 * @twiggy/schemas's `OrderPreview` — packages/db converts Date <-> ISO string at its
 * boundary, the same way money converts paise <-> rupees.
 */
export interface OrderPreviewRecord {
  confirmation_id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  cart_hash: string;
  total_paise: number;
  requires_high_value_ack: boolean;
  expires_at: Date;
  consumed_at: Date | null;
}

/** The user's cart as it is right now, read inside the place_order transaction. */
export interface CurrentCartState {
  id: string;
  version: number;
  hash: string;
}

export interface CartItemForHash {
  dish_id: string;
  qty: number;
  unit_price_paise: number;
}

/** 128-bit random confirmation id, hex-encoded (32 chars). */
export function generateConfirmationId(): string {
  return randomBytes(16).toString('hex');
}

/** Deterministic hash of a cart's contents, order-independent (sorted by dish_id). */
export function hashCartItems(items: CartItemForHash[]): string {
  const canonical = [...items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((i) => `${i.dish_id}:${i.qty}:${i.unit_price_paise}`)
    .join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

export function computeExpiresAt(now: Date): Date {
  return new Date(now.getTime() + PREVIEW_TTL_MINUTES * 60_000);
}

export function requiresHighValueAck(totalPaise: number): boolean {
  return totalPaise > HIGH_VALUE_THRESHOLD_PAISE;
}

/**
 * place_order's core check. Must run inside a DB transaction with `SELECT ... FOR UPDATE`
 * on the preview row (that locking is the caller's job — this function is pure).
 *
 * Error codes (canonical vocabulary, packages/schemas/src/entities.ts):
 *   - CONFIRMATION_INVALID: unknown id, OR belongs to another user (both are
 *     "invalid" from the caller's point of view — detail.reason distinguishes them
 *     for logs/tests without changing the wire code).
 *   - CONFIRMATION_EXPIRED: the 5-minute TTL passed.
 *   - CONFIRMATION_CONSUMED: already used by a prior place_order call.
 *   - CONFIRMATION_STALE: the preview was issued for a different cart (e.g. an earlier
 *     cart that has since been ordered), or the cart's hash/version changed since
 *     preview_order ran. Binding to the cart id matters: a new cart holding the same
 *     items has the same hash and can have the same version number.
 *   - HIGH_VALUE_ACK_REQUIRED: preview required acknowledge_high_value and it wasn't set.
 *
 * On success the caller must mark `consumed_at` and create the order atomically (see
 * packages/db/src/repository.ts `placeOrder`); retrying with the SAME confirmation id
 * against an already-consumed preview that matches its own resulting order is handled
 * as an idempotent replay by that repository method, not by this function.
 */
export function validatePreviewForPlacement(
  preview: OrderPreviewRecord | null,
  userId: string,
  currentCart: CurrentCartState | null,
  acknowledgeHighValue: boolean | undefined,
  now: Date,
): GuardrailResult<OrderPreviewRecord> {
  if (!preview) {
    return fail(
      'CONFIRMATION_INVALID',
      'This confirmation id is unknown.',
      'Call preview_order again to get a fresh confirmation id for the current cart.',
      { reason: 'unknown_id' },
    );
  }
  if (preview.user_id !== userId) {
    return fail(
      'CONFIRMATION_INVALID',
      'This confirmation id does not belong to you.',
      'Call preview_order again to get your own confirmation id.',
      { reason: 'wrong_user' },
    );
  }
  if (preview.consumed_at) {
    return fail(
      'CONFIRMATION_CONSUMED',
      'This confirmation id has already been used.',
      'If you want to order again, call preview_order again for a fresh id.',
      { consumed_at: preview.consumed_at },
    );
  }
  if (now.getTime() > preview.expires_at.getTime()) {
    return fail(
      'CONFIRMATION_EXPIRED',
      'This confirmation id expired 5 minutes after it was issued.',
      'Call preview_order again to get a fresh confirmation id.',
      { expired_at: preview.expires_at },
    );
  }
  if (!currentCart || preview.cart_id !== currentCart.id) {
    return fail(
      'CONFIRMATION_STALE',
      'This confirmation id was issued for a different cart.',
      'Call preview_order again to re-confirm the current cart before placing the order.',
      { reason: 'cart_mismatch' },
    );
  }
  if (preview.cart_version !== currentCart.version || preview.cart_hash !== currentCart.hash) {
    return fail(
      'CONFIRMATION_STALE',
      'The cart changed since this confirmation id was issued.',
      'Call preview_order again to re-confirm the current cart before placing the order.',
      { reason: 'cart_drifted' },
    );
  }
  if (preview.requires_high_value_ack && acknowledgeHighValue !== true) {
    return fail(
      'HIGH_VALUE_ACK_REQUIRED',
      'This order is above \u20b92,000 and needs a second explicit yes.',
      'Ask the user to confirm again, then call place_order with acknowledge_high_value: true.',
      { total_paise: preview.total_paise },
    );
  }
  return ok(preview);
}
