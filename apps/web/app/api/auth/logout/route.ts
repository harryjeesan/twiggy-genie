import type { NextRequest } from 'next/server';
import { clearedSessionCookie, endSession, SESSION_COOKIE } from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

/** Logout: drops the cached agent and deletes the session cookie, then goes home (as a guest). */
export function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  endSession(request.cookies.get(SESSION_COOKIE)?.value);
  return new Response(null, {
    status: 303,
    headers: { Location: '/', 'Set-Cookie': clearedSessionCookie(), 'Cache-Control': 'no-store' },
  });
}
