/**
 * Server-side calls from Next route handlers to the Twiggy REST API
 * (`{TWIGGY_API_URL}/api/v1/...`). The user's bearer token is read from the
 * sealed session cookie on the server and never reaches the browser.
 */
import 'server-only';
import type { UserProfile } from '@twiggy/agent';
import { accountApiUrl } from '@/lib/genie-session';

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  /** Readable error for the UI when `ok` is false. */
  error?: string;
}

interface ApiErrorBody {
  code?: string;
  message?: string;
  issues?: Array<{ path?: Array<string | number>; message?: string }>;
}

const FIELD_LABELS: Record<string, string> = {
  email: 'Email',
  password: 'Password',
  diet: 'Diet',
  allergens: 'Allergens',
  city: 'City',
  budget: 'Budget',
  address: 'Address',
};

/** Turns `{ code, message, issues }` from the API into one readable sentence. */
export function readableApiError(status: number, body: ApiErrorBody | undefined): string {
  if (status === 429) return 'Too many attempts. Please wait a minute and try again.';
  const issues = body?.issues ?? [];
  if (issues.length > 0) {
    return issues
      .map((i) => {
        const field = String(i.path?.[0] ?? '');
        const label = FIELD_LABELS[field];
        if (field === 'email') return 'Enter a valid email address.';
        if (field === 'password') return 'Password must be at least 8 characters.';
        return label
          ? `${label}: ${i.message ?? 'invalid value'}.`
          : (i.message ?? 'Invalid input.');
      })
      .filter((m, idx, all) => all.indexOf(m) === idx)
      .join(' ');
  }
  if (body?.message) return body.message;
  if (status >= 500) return 'The Twiggy server had a problem. Please try again.';
  return `Request failed (HTTP ${status}).`;
}

export async function callTwiggyApi<T>(
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const apiUrl = accountApiUrl();
  if (!apiUrl) {
    return {
      ok: false,
      status: 503,
      error: 'Accounts are not available: the web app is not connected to a Twiggy server.',
    };
  }
  let res: Response;
  try {
    res = await fetch(`${apiUrl}/api/v1${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
    });
  } catch (err) {
    console.error(`[twiggy-api] ${path} unreachable:`, err);
    return { ok: false, status: 502, error: 'Could not reach the Twiggy server.' };
  }
  const body = (await res.json().catch(() => undefined)) as unknown;
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: readableApiError(res.status, body as ApiErrorBody | undefined),
    };
  }
  return { ok: true, status: res.status, data: body as T };
}

/** Shape of GET/PUT /api/v1/me/profile. */
export interface ApiProfile {
  display_name?: string | null;
  diet: UserProfile['diet'];
  allergens: string[];
  city: string;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  budget?: number | null;
}

export function toUserProfile(p: ApiProfile): UserProfile {
  return {
    diet: p.diet,
    allergens: p.allergens,
    city: p.city,
    ...(typeof p.budget === 'number' ? { budget: p.budget } : {}),
  };
}

/** A profile is ready for chatting once it has a city (signup leaves it blank). */
export function isProfileComplete(p: UserProfile): boolean {
  return p.city.trim().length > 0;
}
