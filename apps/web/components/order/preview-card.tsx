'use client';

import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatRupees } from '@/lib/utils';
import type { PreviewOrderOutput } from '@twiggy/agent';

/**
 * The preview card + explicit yes gate (docs/PLAN.md "Confirmation in the
 * UI": the place button and the word "yes" are the only ways to call
 * place_order). The buttons send a plain confirmation message through the
 * normal chat path; they never call place_order directly. The code-level
 * gate in packages/agent (preview shown in an earlier turn, matching
 * confirmation id, affirmative message) and the server's single-use
 * confirmation id are what let the order through.
 *
 * Over ₹2,000 it takes two separate yeses, as when typing: the first click
 * ("Place order") gets the server's HIGH_VALUE_ACK_REQUIRED, then the card
 * switches to "Yes, I confirm ₹X", which is the second yes.
 */
export function PreviewCard({
  preview,
  onConfirm,
  onDismiss,
  busy,
  awaitingSecondYes,
}: {
  preview: PreviewOrderOutput;
  /** Sends `message` as the user's chat message. */
  onConfirm: (message: string) => void;
  onDismiss: () => void;
  busy?: boolean;
  awaitingSecondYes?: boolean;
}) {
  const total = formatRupees(preview.total);
  return (
    <Card className="border-primary/40">
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          Order preview
          {preview.requires_high_value_ack && <Badge variant="warning">over ₹2,000</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <ul className="flex flex-col gap-1">
          {preview.items.map((item) => (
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
          <span>{total}</span>
        </div>
        <div className="text-xs text-muted-foreground">ETA ~{preview.eta_minutes} minutes</div>
        {preview.warnings.map((w) => (
          <div key={w} className="rounded bg-warning/10 px-2 py-1 text-xs text-warning">
            {w}
          </div>
        ))}
        {awaitingSecondYes && (
          <div className="rounded bg-warning/10 px-2 py-1 text-xs text-warning">
            This order is over ₹2,000. Confirm once more to place it.
          </div>
        )}
        <div className="text-xs text-muted-foreground">
          Expires at {new Date(preview.expires_at).toLocaleTimeString()}
        </div>
      </CardContent>
      <CardFooter>
        {awaitingSecondYes ? (
          <Button size="sm" onClick={() => onConfirm(`Yes, I confirm ${total}`)} disabled={busy}>
            Yes, I confirm {total}
          </Button>
        ) : (
          <Button size="sm" onClick={() => onConfirm('yes')} disabled={busy}>
            Place order · {total}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDismiss} disabled={busy}>
          Not now
        </Button>
      </CardFooter>
    </Card>
  );
}
