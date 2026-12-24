/**
 * Plain `Response` JSON helper for route handlers.
 *
 * NOTE: deliberately NOT `NextResponse.json`. On this Next 16/Turbopack
 * build, constructing a `NextResponse` in a route handler that has
 * `await`ed anything from `@twiggy/agent` first produces an object that is
 * functionally a Response (right status, right body) but fails Next's own
 * internal `instanceof Response` check, which surfaces as a baffling
 * "No response is returned from route handler ... received 'l'" 500 with
 * no stack trace into app code. A plain `Response`, built from the Node
 * runtime's own global `Response`/`Headers`, does not hit this. See
 * `app/api/chat/route.ts` for the fuller note from where this was first
 * diagnosed.
 */
export function jsonResponse(
  data: unknown,
  init?: { status?: number; headers?: Record<string, string> },
): Response {
  return new Response(JSON.stringify(data), {
    status: init?.status ?? 200,
    // Every JSON reply here is about one user's session (cart, profile, chat) or an action,
    // so no browser or shared cache may keep it. A route can still pass its own Cache-Control.
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      ...init?.headers,
    },
  });
}

/**
 * Rejects cross-site state-changing requests (defence in depth on top of the
 * SameSite=Lax session cookie): when an `Origin` header is present it must
 * match the request's own host.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function forbiddenCrossOrigin(): Response {
  return jsonResponse({ error: 'Cross-site request refused.' }, { status: 403 });
}
