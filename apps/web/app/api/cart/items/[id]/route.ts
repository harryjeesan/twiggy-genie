import type { NextRequest } from 'next/server';
import { handleCartEdit } from '@/lib/cart-edit';
import { jsonResponse } from '@/lib/http';

export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string }> };

/** The cart panel's + and - buttons: `{ quantity }` for one cart line. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { quantity?: unknown } | null;
  if (typeof body?.quantity !== 'number') {
    return jsonResponse({ error: 'quantity must be a number.' }, { status: 400 });
  }
  return handleCartEdit(request, { kind: 'set', itemId: id, quantity: body.quantity });
}

/** The cart panel's remove button for one line. */
export async function DELETE(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return handleCartEdit(request, { kind: 'remove', itemId: id });
}
