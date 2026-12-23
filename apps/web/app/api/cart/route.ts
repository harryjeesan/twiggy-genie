import type { NextRequest } from 'next/server';
import { getExistingSession, SESSION_COOKIE } from '@/lib/genie-session';
import { jsonResponse } from '@/lib/http';
import { handleCartEdit } from '@/lib/cart-edit';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const entry = await getExistingSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!entry) {
    // Empty cart in the @twiggy/schemas CartView shape.
    return jsonResponse({
      restaurant_id: null,
      status: 'active',
      items: [],
      subtotal: 0,
      total: 0,
      eta_minutes: null,
      budget: { limit: null, status: 'unknown' },
    });
  }
  const cart = await entry.agent.getCart();
  return jsonResponse(cart);
}

/** The cart panel's "Clear cart" button. */
export async function DELETE(request: NextRequest) {
  return handleCartEdit(request, { kind: 'clear' });
}
