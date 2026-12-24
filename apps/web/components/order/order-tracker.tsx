'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface TrackState {
  status: string;
  timeline?: Array<{ status: string; at: string }>;
  eta_remaining_minutes?: number;
  /** When the order goes out for delivery; cancelling is possible until then. */
  cancellable_until?: string;
  /** Wall-clock delivery time; preferred over eta_remaining_minutes, which is simulated time. */
  estimated_delivery_at?: string;
}

const CANCELLABLE = new Set(['PLACED', 'ACCEPTED', 'PREPARING']);

/** Spoken time left, for screen readers (the bar itself is visual only). */
function describeTimeLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min} min ${sec} s left to cancel` : `${sec} s left to cancel`;
}

const STATUS_VARIANT: Record<
  string,
  'default' | 'success' | 'warning' | 'destructive' | 'primary'
> = {
  PLACED: 'primary',
  ACCEPTED: 'primary',
  PREPARING: 'warning',
  OUT_FOR_DELIVERY: 'warning',
  DELIVERED: 'success',
  CANCELLED: 'destructive',
};

/** Order tracker fed by SSE (docs/PLAN.md G3), via /api/orders/[id]/stream. */
export function OrderTracker({
  orderId,
  onCancelled,
}: {
  orderId: string;
  /** Called after the Cancel button cancelled the order, with Genie's chat message for it. */
  onCancelled?: (chatNote: string) => void;
}) {
  const [state, setState] = useState<TrackState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  useEffect(() => {
    const source = new EventSource(`/api/orders/${orderId}/stream`);
    source.onmessage = (ev) => {
      try {
        setState(JSON.parse(ev.data) as TrackState);
      } catch {
        // ignore malformed events
      }
    };
    source.onerror = () => source.close();
    return () => source.close();
  }, [orderId]);

  const deadline = state?.cancellable_until ? Date.parse(state.cancellable_until) : NaN;
  const remainingMs = deadline - now;
  const canCancel =
    !!state && CANCELLABLE.has(state.status) && Number.isFinite(remainingMs) && remainingMs > 0;
  // The bar runs from when the order was placed (full) to when it goes out for delivery (empty).
  const placedAt = Date.parse(state?.timeline?.find((t) => t.status === 'PLACED')?.at ?? '');
  const windowMs = deadline - placedAt;
  const barPercent =
    Number.isFinite(windowMs) && windowMs > 0
      ? Math.min(100, Math.max(0, (remainingMs / windowMs) * 100))
      : 100;

  const finished = !state || state.status === 'DELIVERED' || state.status === 'CANCELLED';
  useEffect(() => {
    if (finished) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [finished]);

  // Real minutes to delivery; the stream's eta_remaining_minutes is simulated time.
  const deliveryAt = Date.parse(state?.estimated_delivery_at ?? '');
  const etaMinutes = Number.isFinite(deliveryAt)
    ? Math.max(0, Math.ceil((deliveryAt - now) / 60_000))
    : state?.eta_remaining_minutes;

  async function cancelOrder() {
    setCancelling(true);
    setCancelError(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST',
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; chat_note?: string };
      if (!res.ok) {
        setCancelError(body.error ?? 'Could not cancel the order. Please try again.');
        return;
      }
      setState((s) => (s ? { ...s, status: 'CANCELLED', cancellable_until: undefined } : s));
      onCancelled?.(body.chat_note ?? `Order ${orderId.slice(0, 8)} has been cancelled.`);
    } catch {
      setCancelError('Could not reach the server. Please try again.');
    } finally {
      setCancelling(false);
      setConfirming(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          Order {orderId.slice(0, 8)}
          {state && (
            <Badge variant={STATUS_VARIANT[state.status] ?? 'default'}>{state.status}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
        {!state ? (
          <p>Connecting…</p>
        ) : (
          <>
            {typeof etaMinutes === 'number' && !finished && (
              <p>
                {etaMinutes > 0 ? `Arriving in about ${etaMinutes} min` : 'Arriving any moment'}
              </p>
            )}
            <ul className="flex flex-col gap-0.5 text-xs">
              {state.timeline?.map((t) => (
                <li key={t.status} className="flex justify-between">
                  <span>{t.status}</span>
                  <span>{new Date(t.at).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
            {canCancel &&
              (confirming ? (
                <div className="flex flex-col gap-2 rounded-md border border-border p-2">
                  <p className="text-foreground">Cancel this order?</p>
                  {state.status === 'PREPARING' && (
                    <p className="rounded bg-warning/15 px-2 py-1 text-xs text-foreground">
                      The restaurant has started cooking it, so you may be charged.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={cancelling}
                      onClick={cancelOrder}
                    >
                      {cancelling ? 'Cancelling…' : 'Yes, cancel'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={cancelling}
                      onClick={() => setConfirming(false)}
                    >
                      Keep it
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  className="relative overflow-hidden"
                  onClick={() => setConfirming(true)}
                >
                  <span
                    aria-hidden
                    className="absolute inset-y-0 left-0 bg-destructive/25 transition-[width] duration-1000 ease-linear"
                    style={{ width: `${barPercent}%` }}
                  />
                  <span className="relative">Cancel order</span>
                  <span className="sr-only">, {describeTimeLeft(remainingMs)}</span>
                </Button>
              ))}
            {cancelError && <p className="text-xs text-destructive">{cancelError}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
