import type { NextRequest } from 'next/server';
import { accountToken, SESSION_COOKIE } from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi } from '@/lib/twiggy-api';

export const runtime = 'nodejs';

/**
 * DELETE /api/tokens/:id -> DELETE /api/v1/me/tokens/:id. Revokes one of the account's
 * tokens; anything that was using it (an assistant, another browser) stops working at once.
 * The server refuses to revoke the token this browser is using (409): Log out does that.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  const { id } = await params;
  if (!/^[\w-]{1,128}$/.test(id)) return jsonResponse({ error: 'No such token.' }, { status: 404 });
  const token = accountToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!token) return jsonResponse({ error: 'Log in to manage your tokens.' }, { status: 401 });
  const res = await callTwiggyApi(`/me/tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });
  if (!res.ok) {
    return jsonResponse(
      { error: res.error ?? 'Could not revoke the token.' },
      { status: res.status },
    );
  }
  return jsonResponse({ ok: true });
}
