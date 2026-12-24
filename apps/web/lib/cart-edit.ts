/**
 * Cart edits from the cart panel's buttons (+, -, remove, clear). They go to the Twiggy REST
 * API with the session's own bearer token, so the server's checks (quantity caps, own cart only)
 * still apply. Genie is told about each edit and its order preview is dropped, so the next order
 * needs a fresh preview and a fresh yes.
 */
import 'server-only';
import type { Cart } from '@twiggy/agent';
import {
  getExistingSession,
  loadChatState,
  saveChatState,
  SESSION_COOKIE,
  type SessionEntry,
} from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi } from '@/lib/twiggy-api';
import type { NextRequest } from 'next/server';

export type CartEdit =
  | { kind: 'set'; itemId: string; quantity: number }
  | { kind: 'remove'; itemId: string }
  | { kind: 'clear' };

const ITEM_ID = /^[\w-]{1,128}$/;
export const MAX_LINE_QUANTITY = 20;

function describe(edit: CartEdit, before: Cart): string {
  if (edit.kind === 'clear') return 'emptied the cart';
  const name = before.items.find((i) => i.item_id === edit.itemId)?.name ?? 'an item';
  if (edit.kind === 'remove') return `removed ${name}`;
  return `set ${name} to ${edit.quantity}`;
}

async function apply(entry: SessionEntry, token: string, edit: CartEdit, before: Cart) {
  if (edit.kind === 'clear') {
    for (const item of before.items) {
      const res = await callTwiggyApi<Cart>(`/cart/items/${encodeURIComponent(item.item_id)}`, {
        method: 'DELETE',
        token,
      });
      if (!res.ok && res.status !== 404) return res;
    }
    return { ok: true as const, status: 200, data: await entry.agent.getCart() };
  }
  const path = `/cart/items/${encodeURIComponent(edit.itemId)}`;
  return edit.kind === 'remove'
    ? callTwiggyApi<Cart>(path, { method: 'DELETE', token })
    : callTwiggyApi<Cart>(path, { method: 'PATCH', token, body: { quantity: edit.quantity } });
}

/** Runs one edit for the request's session and returns the updated cart (or an error). */
export async function handleCartEdit(request: NextRequest, edit: CartEdit): Promise<Response> {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  if (edit.kind !== 'clear' && !ITEM_ID.test(edit.itemId)) {
    return jsonResponse({ error: 'Unknown cart item.' }, { status: 400 });
  }
  if (
    edit.kind === 'set' &&
    (!Number.isInteger(edit.quantity) || edit.quantity < 1 || edit.quantity > MAX_LINE_QUANTITY)
  ) {
    return jsonResponse(
      { error: `Quantity must be between 1 and ${MAX_LINE_QUANTITY}.` },
      { status: 400 },
    );
  }
  const entry = await getExistingSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!entry) return jsonResponse({ error: 'No session.' }, { status: 404 });
  if (!entry.token) {
    return jsonResponse(
      { error: 'Cart editing needs the Twiggy server; ask Genie instead.' },
      { status: 503 },
    );
  }

  try {
    await loadChatState(entry);
    const before = await entry.agent.getCart();
    const result = await apply(entry, entry.token, edit, before);
    if (!result.ok) {
      return jsonResponse(
        { error: result.error ?? 'Could not change the cart.' },
        { status: result.status >= 500 ? 502 : result.status },
      );
    }
    await entry.agent.noteCartEdited(describe(edit, before));
    await saveChatState(entry);
    return jsonResponse(result.data);
  } catch (err) {
    console.error('[api/cart] edit failed:', err);
    return jsonResponse(
      { error: 'Something went wrong on our side. Please try again.' },
      { status: 500 },
    );
  }
}
