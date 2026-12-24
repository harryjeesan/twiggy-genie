'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatPanel, type ChatPanelHandle } from '@/components/chat/chat-panel';
import { CartPanel } from '@/components/cart/cart-panel';
import { PreviewCard } from '@/components/order/preview-card';
import { OrderTracker } from '@/components/order/order-tracker';
import type { Cart, PreviewOrderOutput } from '@twiggy/agent';

/** Dish ids and quantities, order-independent. */
function cartKey(items: Array<{ dish_id: string; quantity: number }>): string {
  return items
    .map((i) => `${i.dish_id}x${i.quantity}`)
    .sort()
    .join(',');
}

/** The Genie chat + cart + preview + tracker. `guest` shows the sign-up prompt. */
export function GenieApp({ guest }: { guest: boolean }) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [preview, setPreviewState] = useState<PreviewOrderOutput | null>(null);
  // Set once the server answered the first "yes" with HIGH_VALUE_ACK_REQUIRED.
  const [awaitingSecondYes, setAwaitingSecondYes] = useState(false);
  /** When the preview card was last set, to ignore cart reads that started before it. */
  const previewSetAt = useRef(0);
  const setPreview = useCallback((p: PreviewOrderOutput | null) => {
    previewSetAt.current = Date.now();
    setPreviewState(p);
    setAwaitingSecondYes(false);
  }, []);
  /** When the cart shown was requested. */
  const [cartReadAt, setCartReadAt] = useState(0);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);
  const chatRef = useRef<ChatPanelHandle>(null);

  const refreshCart = useCallback(async () => {
    try {
      const startedAt = Date.now();
      const res = await fetch('/api/cart');
      if (res.ok) {
        setCart((await res.json()) as Cart);
        setCartReadAt(startedAt);
      }
    } catch {
      // best-effort; the chat trace already shows the authoritative result
    }
  }, []);

  useEffect(() => {
    void refreshCart();
  }, [refreshCart]);

  // The preview card describes one exact cart. Once the cart is emptied or changed (read after
  // the preview was shown), the card is out of date: close it so it can't offer a stale order.
  useEffect(() => {
    if (!preview || !cart || cartReadAt < previewSetAt.current) return;
    if (cartKey(cart.items) !== cartKey(preview.items)) setPreview(null);
  }, [cart, cartReadAt, preview, setPreview]);

  return (
    <main className="flex h-full flex-col gap-6 px-4 pb-4 pt-2 sm:px-7 sm:pb-7 lg:flex-row">
      <h1 className="sr-only">Twiggy Genie</h1>
      <section className="glass flex min-h-[70vh] min-w-0 flex-1 flex-col overflow-hidden rounded-3xl lg:min-h-0">
        <ChatPanel
          ref={chatRef}
          guest={guest}
          onCartMightHaveChanged={refreshCart}
          onPreview={setPreview}
          onHighValueAckNeeded={() => setAwaitingSecondYes(true)}
          onBusyChange={setChatBusy}
          onOrderPlaced={(id) => {
            setOrderId(id);
            void refreshCart();
          }}
        />
      </section>
      <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-[300px] lg:overflow-y-auto">
        <CartPanel
          cart={cart}
          disabled={chatBusy || confirming}
          onCartChanged={(next) => {
            setCart(next);
            setCartReadAt(Date.now());
            // Genie dropped its preview too: the next order needs a fresh preview and yes.
            setPreview(null);
          }}
        />
        {preview && (
          <PreviewCard
            preview={preview}
            busy={confirming}
            awaitingSecondYes={awaitingSecondYes}
            onConfirm={async (message) => {
              setConfirming(true);
              try {
                // Same gated chat path as typing it: never calls place_order directly.
                await chatRef.current?.send(message);
              } finally {
                setConfirming(false);
              }
            }}
            onDismiss={() => setPreview(null)}
          />
        )}
        {orderId && (
          <OrderTracker
            orderId={orderId}
            onCancelled={(note) => chatRef.current?.addAssistantNote(note)}
          />
        )}
      </aside>
    </main>
  );
}
