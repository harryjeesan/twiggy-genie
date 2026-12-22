import type { NextRequest } from 'next/server';
import { accountToken, SESSION_COOKIE } from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi } from '@/lib/twiggy-api';

export const runtime = 'nodejs';

/**
 * POST /api/tokens -> POST /api/v1/me/tokens. Mints a NEW MCP bearer token for
 * the logged-in user and returns it once, so they can paste it into their own
 * AI assistant. (Different from the session's token, which stays server-side.)
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  const token = accountToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!token) return jsonResponse({ error: 'Log in to connect an assistant.' }, { status: 401 });
  const res = await callTwiggyApi<{ token: string }>('/me/tokens', { method: 'POST', token });
  if (!res.ok || !res.data?.token) {
    return jsonResponse(
      { error: res.error ?? 'Could not create a token.' },
      { status: res.status },
    );
  }
  const out = jsonResponse({ token: res.data.token });
  out.headers.set('Cache-Control', 'no-store');
  return out;
}
