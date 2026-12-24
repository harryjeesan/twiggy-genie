'use client';

import { useState } from 'react';
import { Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatRupees } from '@/lib/utils';
import type { Cart } from '@twiggy/agent';

/** The server's per-line cap; the server checks it again. */
const MAX_LINE_QUANTITY = 20;

/**
 * The live cart panel (docs/PLAN.md G1): always reflects the server's view_cart, not local
 * optimism. The +, -, remove and Clear buttons change the cart through the Twiggy server
 * (same checks as the chat) and then show the cart the server returns.
 */
export function CartPanel({
  cart,
  disabled = false,
  onCartChanged,
}: {
  cart: Cart | null;
  /** True while Genie is answering, so a button edit can't race a chat turn. */
  disabled?: boolean;
  onCartChanged: (cart: Cart) => void;
}) {
  const [pending, setPending] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = disabled || pending;

  async function edit(url: string, init: RequestInit) {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(url, init);
      const body = (await res.json().catch(() => null)) as (Cart & { error?: string }) | null;
      if (!res.ok || !body) {
        setError(body?.error ?? 'Could not change the cart. Please try again.');
        return;
      }
      onCartChanged(body);
    } catch {
      setError('Could not reach the server. Please try again.');
    } finally {
      setPending(false);
      setConfirmClear(false);
    }
  }

  const setQuantity = (itemId: string, quantity: number) =>
    edit(`/api/cart/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quantity }),
    });
  const remove = (itemId: string) =>
    edit(`/api/cart/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
  const clear = () => edit('/api/cart', { method: 'DELETE' });

  const empty = !cart || cart.items.length === 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-4 p-5 pb-3">
        <ShoppingBag className="size-7 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <CardTitle className="text-lg">Cart</CardTitle>
          {empty && (
            <p className="text-sm text-foreground/75">
              Nothing yet. Ask Genie for something to eat.
            </p>
          )}
        </div>
        {!empty &&
          (confirmClear ? (
            <div className="flex items-center gap-1">
              <Button size="sm" variant="destructive" disabled={locked} onClick={clear}>
                Yes, clear
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => setConfirmClear(false)}
              >
                Keep
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => setConfirmClear(true)}
            >
              Clear cart
            </Button>
          ))}
      </CardHeader>
      <CardContent className={empty && !error ? 'hidden' : 'flex flex-col gap-2 px-5 pb-5 text-sm'}>
        {empty ? null : (
          <>
            <ul className="flex flex-col gap-2">
              {cart.items.map((item) => (
                <li key={item.item_id} className="flex flex-col gap-1">
                  <div className="flex justify-between gap-2 text-muted-foreground">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{item.name}</span>
                    <span className="shrink-0">{formatRupees(item.line_total)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 w-7 px-0"
                      aria-label={`One less ${item.name}`}
                      disabled={locked}
                      onClick={() =>
                        item.quantity > 1
                          ? setQuantity(item.item_id, item.quantity - 1)
                          : remove(item.item_id)
                      }
                    >
                      <Minus className="h-3 w-3" />
                    </Button>
                    <span className="w-6 text-center tabular-nums" aria-label="Quantity">
                      {item.quantity}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 w-7 px-0"
                      aria-label={`One more ${item.name}`}
                      disabled={locked || item.quantity >= MAX_LINE_QUANTITY}
                      onClick={() => setQuantity(item.item_id, item.quantity + 1)}
                    >
                      <Plus className="h-3 w-3" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto h-7 w-7 px-0 text-muted-foreground"
                      aria-label={`Remove ${item.name}`}
                      disabled={locked}
                      onClick={() => remove(item.item_id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex justify-between border-t border-border pt-2 font-medium">
              <span>Total</span>
              <span>{formatRupees(cart.total)}</span>
            </div>
            {cart.eta_minutes != null && (
              <div className="text-xs text-muted-foreground">ETA ~{cart.eta_minutes} minutes</div>
            )}
            {cart.budget.status === 'over_budget' && (
              <Badge variant="warning">
                over your budget
                {cart.budget.limit != null ? ` of ${formatRupees(cart.budget.limit)}` : ''}
              </Badge>
            )}
          </>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
