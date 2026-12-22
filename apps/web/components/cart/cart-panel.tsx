'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatRupees } from '@/lib/utils';
import type { Cart } from '@twiggy/agent';

/** The live cart panel (docs/PLAN.md G1): always reflects the server's view_cart, not local optimism. */
export function CartPanel({ cart }: { cart: Cart | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cart</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {!cart || cart.items.length === 0 ? (
          <p className="text-muted-foreground">Nothing yet -- ask Genie for something to eat.</p>
        ) : (
          <>
            <ul className="flex flex-col gap-1">
              {cart.items.map((item) => (
                <li key={item.item_id} className="flex justify-between text-muted-foreground">
                  <span>
                    {item.name} × {item.quantity}
                  </span>
                  <span>{formatRupees(item.line_total)}</span>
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
      </CardContent>
    </Card>
  );
}
