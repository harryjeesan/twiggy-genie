'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

interface TrackState {
  status: string;
  timeline?: Array<{ status: string; at: string }>;
  eta_remaining_minutes?: number;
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
export function OrderTracker({ orderId }: { orderId: string }) {
  const [state, setState] = useState<TrackState | null>(null);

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
            {typeof state.eta_remaining_minutes === 'number' && state.status !== 'DELIVERED' && (
              <p>ETA ~{state.eta_remaining_minutes} min remaining</p>
            )}
            <ul className="flex flex-col gap-0.5 text-xs">
              {state.timeline?.map((t) => (
                <li key={t.status} className="flex justify-between">
                  <span>{t.status}</span>
                  <span>{new Date(t.at).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
