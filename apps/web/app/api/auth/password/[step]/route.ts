import type { NextRequest } from 'next/server';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi } from '@/lib/twiggy-api';

export const runtime = 'nodejs';

/** The fields each step forwards; anything else in the body is dropped. */
const FIELDS = {
  forgot: ['email'],
  verify: ['email', 'code'],
  reset: ['reset_token', 'password'],
} as const;

type Step = keyof typeof FIELDS;

/**
 * POST /api/auth/password/{forgot,verify,reset} -> POST /api/v1/auth/password/{step}.
 * No session is needed or changed: after a reset the user logs in with the new password.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ step: string }> }) {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  const { step } = await ctx.params;
  if (!(step in FIELDS)) return jsonResponse({ error: 'Not found.' }, { status: 404 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request.' }, { status: 400 });
  const forward: Record<string, unknown> = {};
  for (const f of FIELDS[step as Step]) forward[f] = body[f];

  const res = await callTwiggyApi<Record<string, unknown>>(`/auth/password/${step}`, {
    method: 'POST',
    body: forward,
  });
  if (!res.ok) return jsonResponse({ error: res.error }, { status: res.status || 500 });
  return jsonResponse(res.data ?? { ok: true });
}
