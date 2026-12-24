import 'server-only';
import { cookies } from 'next/headers';
import {
  accountToken,
  readSessionInfo,
  SESSION_COOKIE,
  type SessionInfo,
} from '@/lib/genie-session';

/** Session info for server components (no token). `undefined` = no session yet (a guest). */
export async function currentSession(): Promise<SessionInfo | undefined> {
  return readSessionInfo((await cookies()).get(SESSION_COOKIE)?.value);
}

/** The account's bearer token, for server-side API calls from server components. */
export async function currentAccountToken(): Promise<string | undefined> {
  return accountToken((await cookies()).get(SESSION_COOKIE)?.value);
}
