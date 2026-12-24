import type { NextRequest } from 'next/server';
import { accountToken, SESSION_COOKIE, updateAccountProfile } from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi, toUserProfile, type ApiProfile } from '@/lib/twiggy-api';

export const runtime = 'nodejs';

const NOT_LOGGED_IN = { error: 'Log in to view and save your profile.' };

export async function GET(request: NextRequest) {
  const token = accountToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!token) return jsonResponse(NOT_LOGGED_IN, { status: 401 });
  const res = await callTwiggyApi<ApiProfile>('/me/profile', { token });
  if (!res.ok) return jsonResponse({ error: res.error }, { status: res.status });
  return jsonResponse(res.data);
}

/** PUT /api/profile -> PUT /api/v1/me/profile, then refreshes the profile in the session. */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const token = accountToken(cookie);
  if (!token) return jsonResponse(NOT_LOGGED_IN, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request.' }, { status: 400 });
  // Only forward the fields the profile has; the server validates and normalises them.
  const res = await callTwiggyApi<ApiProfile>('/me/profile', {
    method: 'PUT',
    token,
    body: {
      display_name: body.display_name,
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      address: body.address,
      lat: body.lat,
      lng: body.lng,
      budget: body.budget,
    },
  });
  if (!res.ok || !res.data) return jsonResponse({ error: res.error }, { status: res.status });

  const out = jsonResponse(res.data);
  const setCookie = updateAccountProfile(cookie, toUserProfile(res.data));
  if (setCookie) out.headers.append('Set-Cookie', setCookie);
  return out;
}
