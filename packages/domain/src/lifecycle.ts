/**
 * Order lifecycle simulator. Status is a PURE function of `placed_at`, the order's
 * prep/ETA minutes, "now", and the SIM_SPEED multiplier — no background worker is
 * required for correctness. A light ticker (owned by whoever runs the order-events/SSE
 * loop — likely Team 2/3) can call `computeOrderStatus` on an interval just to persist
 * `order_events` rows / push SSE; it must never be the source of truth.
 *
 * Timeline (simulated minutes since placed_at):
 *   PLACED              @ 0
 *   ACCEPTED             @ min(1, prepMinutes)
 *   PREPARING            @ min(2, prepMinutes)
 *   OUT_FOR_DELIVERY      @ prepMinutes            (prep end)
 *   DELIVERED            @ etaMinutes              (prep + travel)
 *
 * SIM_SPEED (env var, default 1) scales real wall-clock time into simulated minutes:
 *   simulatedMinutesElapsed = realMinutesElapsed * SIM_SPEED
 */
// OrderStatus is canonical in @twiggy/schemas (ORDER_STATUS_VALUES / OrderStatusSchema)
// — re-exported here (not redefined) so this stays the single source of truth.
export type { OrderStatus } from '@twiggy/schemas';
import type { OrderStatus } from '@twiggy/schemas';
import { fail, ok, type GuardrailResult } from './types.js';

export const DEFAULT_SIM_SPEED = 1;

export interface LifecycleMilestone {
  status: Exclude<OrderStatus, 'CANCELLED'>;
  atSimMinutes: number;
  at: Date;
}

export interface LifecycleTimeline {
  milestones: LifecycleMilestone[];
  currentStatus: Exclude<OrderStatus, 'CANCELLED'>;
  etaRemainingMinutes: number;
  deliveredAt: Date;
}

export function simMinutesElapsed(
  placedAt: Date,
  now: Date,
  simSpeed: number = DEFAULT_SIM_SPEED,
): number {
  const realMinutes = (now.getTime() - placedAt.getTime()) / 60_000;
  return Math.max(0, realMinutes) * simSpeed;
}

function addSimMinutes(placedAt: Date, simMinutes: number, simSpeed: number): Date {
  // Inverse of simMinutesElapsed: real minutes = simMinutes / simSpeed
  const realMs = (simMinutes / simSpeed) * 60_000;
  return new Date(placedAt.getTime() + realMs);
}

/**
 * Pure function: given when the order was placed, its prep/ETA minutes, and "now",
 * return the full timeline and current (non-cancelled) status.
 */
export function computeLifecycleTimeline(
  placedAt: Date,
  prepMinutes: number,
  etaMinutes: number,
  now: Date,
  simSpeed: number = DEFAULT_SIM_SPEED,
): LifecycleTimeline {
  const acceptedAtMin = Math.min(1, prepMinutes);
  const preparingAtMin = Math.min(2, prepMinutes);
  const outForDeliveryAtMin = prepMinutes;
  const deliveredAtMin = Math.max(etaMinutes, outForDeliveryAtMin);

  const milestones: LifecycleMilestone[] = [
    { status: 'PLACED', atSimMinutes: 0, at: placedAt },
    {
      status: 'ACCEPTED',
      atSimMinutes: acceptedAtMin,
      at: addSimMinutes(placedAt, acceptedAtMin, simSpeed),
    },
    {
      status: 'PREPARING',
      atSimMinutes: preparingAtMin,
      at: addSimMinutes(placedAt, preparingAtMin, simSpeed),
    },
    {
      status: 'OUT_FOR_DELIVERY',
      atSimMinutes: outForDeliveryAtMin,
      at: addSimMinutes(placedAt, outForDeliveryAtMin, simSpeed),
    },
    {
      status: 'DELIVERED',
      atSimMinutes: deliveredAtMin,
      at: addSimMinutes(placedAt, deliveredAtMin, simSpeed),
    },
  ];

  const elapsed = simMinutesElapsed(placedAt, now, simSpeed);
  let currentStatus: Exclude<OrderStatus, 'CANCELLED'> = 'PLACED';
  for (const m of milestones) {
    if (elapsed >= m.atSimMinutes) currentStatus = m.status;
  }

  const etaRemainingMinutes = Math.max(0, Math.round((deliveredAtMin - elapsed) * 10) / 10);

  return {
    milestones,
    currentStatus,
    etaRemainingMinutes,
    deliveredAt: milestones[milestones.length - 1]!.at,
  };
}

/** Status is derived unless the order was explicitly cancelled. */
export function computeOrderStatus(
  placedAt: Date,
  prepMinutes: number,
  etaMinutes: number,
  now: Date,
  cancelledAt: Date | null,
  simSpeed: number = DEFAULT_SIM_SPEED,
): OrderStatus {
  if (cancelledAt) return 'CANCELLED';
  return computeLifecycleTimeline(placedAt, prepMinutes, etaMinutes, now, simSpeed).currentStatus;
}

/** Per docs/PLAN.md: "Cancellation is allowed until OUT_FOR_DELIVERY." */
export function canCancel(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING';
}

/**
 * Guardrail form of {@link canCancel}: fails with ORDER_NOT_CANCELLABLE once the order
 * is out for delivery, delivered, or already cancelled. Used by REST, MCP and Genie.
 */
export function checkCancellable(status: OrderStatus): GuardrailResult {
  if (canCancel(status)) return ok();
  return fail(
    'ORDER_NOT_CANCELLABLE',
    `This order is already ${status} and can no longer be cancelled.`,
    'Orders can only be cancelled before they are out for delivery.',
    { status },
  );
}
