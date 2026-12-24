import 'server-only';
import type { NextRequest } from 'next/server';
import { SESSION_COOKIE, startAccountSession } from '@/lib/genie-session';
import { forbiddenCrossOrigin, isSameOrigin, jsonResponse } from '@/lib/http';
import { callTwiggyApi, isProfileComplete, toUserProfile, type ApiProfile } from '@/lib/twiggy-api';

interface Credentials {
  email: string;
  password: string;
}

/** Client-side-mirroring checks so obvious mistakes get a message without a round trip. */
function validate(body: unknown, mode: 'signup' | 'login'): Credentials | string {
  const b = (body ?? {}) as Partial<Record<keyof Credentials, unknown>>;
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email address.';
  if (!password) return 'Enter your password.';
  if (mode === 'signup' && password.length < 8) return 'Password must be at least 8 characters.';
  return { email, password };
}

/**
 * POST /api/auth/{signup,login}: forwards to the Twiggy server, then stores the
 * returned bearer token (and the user's profile) in the sealed httpOnly cookie.
 * The response body never contains the token.
 */
export async function handleAuth(request: NextRequest, mode: 'signup' | 'login') {
  if (!isSameOrigin(request)) return forbiddenCrossOrigin();
  const creds = validate(await request.json().catch(() => null), mode);
  if (typeof creds === 'string') return jsonResponse({ error: creds }, { status: 400 });

  const auth = await callTwiggyApi<{ token: string }>(`/auth/${mode}`, {
    method: 'POST',
    body: creds,
  });
  if (!auth.ok || !auth.data?.token) {
    const error =
      mode === 'signup' && auth.status === 409
        ? 'An account with this email already exists. Try logging in.'
        : (auth.error ?? 'Something went wrong.');
    return jsonResponse({ error }, { status: auth.status || 500 });
  }

  const profile = await callTwiggyApi<ApiProfile>('/me/profile', { token: auth.data.token });
  if (!profile.ok || !profile.data) {
    return jsonResponse(
      { error: profile.error ?? 'Could not load your profile.' },
      { status: 502 },
    );
  }
  const userProfile = toUserProfile(profile.data);

  let setCookie: string;
  try {
    setCookie = startAccountSession(request.cookies.get(SESSION_COOKIE)?.value, {
      token: auth.data.token,
      email: creds.email,
      profile: userProfile,
    });
  } catch (err) {
    console.error('[account] could not start a session:', err);
    return jsonResponse({ error: 'Could not start a session.' }, { status: 503 });
  }

  const next = mode === 'signup' || !isProfileComplete(userProfile) ? '/profile?welcome=1' : '/';
  const res = jsonResponse({ ok: true, next });
  res.headers.append('Set-Cookie', setCookie);
  return res;
}
