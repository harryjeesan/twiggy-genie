import type { NextRequest } from 'next/server';
import { getOrCreateSession, SESSION_COOKIE } from '@/lib/genie-session';

export const runtime = 'nodejs';

/**
 * G2 memory: on session start, returns "your usual from X" if the user has
 * recent orders, else `{ suggestion: null }`. Creates the session if needed
 * (same cookie as /api/chat). Never fails the page: errors -> null.
 */
export async function GET(request: NextRequest) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  try {
    const { entry, setCookie } = await getOrCreateSession(
      request.cookies.get(SESSION_COOKIE)?.value,
    );
    if (setCookie) headers.append('Set-Cookie', setCookie);
    const usual = await entry.agent.getSessionGreeting();
    return new Response(JSON.stringify({ suggestion: usual?.text ?? null }), { headers });
  } catch (err) {
    console.error('[api/greeting] failed:', err);
    return new Response(JSON.stringify({ suggestion: null }), { headers });
  }
}
