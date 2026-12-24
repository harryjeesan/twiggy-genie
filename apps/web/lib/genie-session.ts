/**
 * Server-side Genie sessions for the web app.
 *
 * Every browser session gets its OWN Twiggy user and bearer token (audit H6):
 * never a shared token. The token, the profile and a session id live in one
 * httpOnly cookie, sealed with AES-256-GCM (encrypted and authenticated) under
 * `GENIE_SESSION_SECRET`, so the client can neither read nor forge it.
 *
 * MCP target (same env config as `@twiggy/agent`, see its config.ts):
 *   - `TWIGGY_API_URL` (production): the real server. A new session mints its
 *     own user via `POST {api}/api/eval/token` with the session's profile.
 *   - a bare `TWIGGY_MCP_URL` + `TWIGGY_MCP_TOKEN` with no derivable API
 *     base (one fixed user for everyone): refused in production, allowed in
 *     development only. When the API base is known, the env token is ignored.
 *   - none: the in-process mock fixture server (development only).
 *
 * Two kinds of session share this cookie (`kind`):
 *   - `guest`: the per-session minted eval user above (the demo works without
 *     an account; nothing is saved beyond the session).
 *   - `account`: a signed-up user. The bearer token comes from
 *     `POST /api/v1/auth/{signup,login}` and the profile from
 *     `GET /api/v1/me/profile`; Genie's MCP tools then run as that user.
 *   Cookies from before `kind` existed are read as `guest`.
 *
 * Serverless: `GenieAgent`s are cached per instance in a bounded, TTL-evicted
 * map. On a cache miss (another instance, cold start, eviction) the agent is
 * rebuilt from the cookie: same user and token, so the cart and orders, which
 * live on the Twiggy server, are intact. The conversation itself (text
 * history, model transcript, confirmation-gate state, message count) is kept
 * on the Twiggy server too: `loadChatState` before each turn and
 * `saveChatState` after it, via `GET/PUT /api/v1/me/chat-sessions/{sid}`, so
 * any instance can continue the chat and a "yes" still confirms the preview
 * another instance showed. Mock mode keeps it in memory only.
 */
import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  connectToMcpServer,
  createGenieAgent,
  createHttpRecentOrdersSource,
  mintEvalToken,
  mintMockToken,
  resolveMcpTarget,
  startMockMcpServer,
  type GenieAgent,
  type GenieMcpSession,
  type UserProfile,
} from '@twiggy/agent';

export const SESSION_COOKIE = 'genie_session';
/** Cookie and cached-agent lifetime. */
const SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;
const AGENT_IDLE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_AGENTS = 200;

export const DEFAULT_DEMO_PROFILE: UserProfile = {
  diet: 'veg',
  allergens: ['peanut'],
  city: 'Bengaluru',
  budget: 500,
};

type Mode = 'real' | 'shared-token' | 'mock';
export type SessionKind = 'account' | 'guest';

interface SessionCookiePayload {
  v: 1;
  sid: string;
  mode: Mode;
  token: string;
  profile: UserProfile;
  kind?: SessionKind;
  /** Account sessions only: shown in the header. */
  email?: string;
}

/** What the UI may know about a session. Never includes the bearer token. */
export interface SessionInfo {
  kind: SessionKind;
  email?: string;
  profile: UserProfile;
}

export interface SessionEntry {
  sid: string;
  agent: GenieAgent;
  profile: UserProfile;
  isMock: boolean;
  lastUsed: number;
  /** Where the chat state is stored (real mode only). */
  stateUrl?: string;
  token?: string;
}

export interface ResolvedSession {
  entry: SessionEntry;
  /** Set-Cookie header value when a new session was created. */
  setCookie?: string;
}

const isProduction = process.env.NODE_ENV === 'production';

// ---- sealed cookie ----------------------------------------------------------

// Next.js bundles each route separately, so module-level state is NOT shared
// between /api/chat, /api/cart, /api/orders/[id]/stream... Keep the dev key and
// the agent cache on globalThis so every route in this process sees the same ones.
const shared = globalThis as typeof globalThis & {
  __genieDevKey?: Buffer;
  __genieAgents?: Map<string, SessionEntry>;
};
function sessionKey(): Buffer {
  const secret = process.env.GENIE_SESSION_SECRET?.trim();
  if (secret) return createHash('sha256').update(secret).digest();
  if (isProduction) {
    throw new Error('GENIE_SESSION_SECRET must be set in production (32+ random bytes).');
  }
  // Development: a per-process key; sessions don't survive a restart, which is fine locally.
  shared.__genieDevKey ??= randomBytes(32);
  return shared.__genieDevKey;
}

function seal(payload: SessionCookiePayload): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(value: string | undefined): SessionCookiePayload | undefined {
  if (!value) return undefined;
  try {
    const raw = Buffer.from(value, 'base64url');
    if (raw.length < 29) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const json = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString(
      'utf8',
    );
    const parsed = JSON.parse(json) as SessionCookiePayload;
    return parsed.v === 1 && parsed.sid && parsed.token ? parsed : undefined;
  } catch {
    return undefined; // tampered, old key, or garbage: treat as no session
  }
}

function cookieHeader(sealed: string, maxAge = SESSION_MAX_AGE_SECONDS): string {
  return [
    `${SESSION_COOKIE}=${sealed}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(isProduction ? ['Secure'] : []),
  ].join('; ');
}

/** Set-Cookie value that deletes the session cookie (logout). */
export function clearedSessionCookie(): string {
  return cookieHeader('', 0);
}

// ---- connecting -------------------------------------------------------------

/**
 * `real` whenever the Twiggy server's base URL is known (TWIGGY_API_URL, or
 * derived from TWIGGY_MCP_URL): each session mints its own user, and any
 * TWIGGY_MCP_TOKEN is ignored. `shared-token` only for a bare MCP URL.
 */
function currentMode(): Mode {
  const target = resolveMcpTarget();
  if (target.isMock) return 'mock';
  return target.apiUrl ? 'real' : 'shared-token';
}

/** Mints a brand-new user + token for a new browser session. */
async function mintSessionToken(mode: Mode, profile: UserProfile): Promise<string> {
  if (mode === 'mock') {
    if (isProduction)
      throw new Error('Refusing the mock MCP server in production: set TWIGGY_API_URL.');
    return mintMockToken({ ...profile }).token;
  }
  if (mode === 'shared-token') {
    if (isProduction) {
      throw new Error(
        'Refusing a shared TWIGGY_MCP_TOKEN in production: every visitor would share one user. Set TWIGGY_API_URL instead.',
      );
    }
    return (process.env.TWIGGY_MCP_TOKEN ?? process.env.MCP_BEARER_TOKEN ?? '').trim();
  }
  const { apiUrl } = resolveMcpTarget();
  return mintEvalToken(apiUrl!, profile);
}

async function connect(
  mode: Mode,
  token: string,
): Promise<{ session: GenieMcpSession; apiUrl?: string }> {
  if (mode === 'mock') {
    const mock = await startMockMcpServer();
    return { session: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }) };
  }
  const target = resolveMcpTarget();
  return {
    session: await connectToMcpServer({ url: target.url, bearerToken: token }),
    apiUrl: target.apiUrl,
  };
}

// ---- per-instance agent cache ----------------------------------------------

const agents: Map<string, SessionEntry> = (shared.__genieAgents ??= new Map());

function evictStale(now: number): void {
  for (const [sid, e] of agents) {
    if (now - e.lastUsed > AGENT_IDLE_TTL_MS) {
      agents.delete(sid);
      void e.agent.close().catch(() => undefined);
    }
  }
  while (agents.size > MAX_CACHED_AGENTS) {
    const [oldestSid, oldest] = [...agents.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    )[0]!;
    agents.delete(oldestSid);
    void oldest.agent.close().catch(() => undefined);
  }
}

async function buildEntry(payload: SessionCookiePayload): Promise<SessionEntry> {
  const { session, apiUrl } = await connect(payload.mode, payload.token);
  const agent = createGenieAgent({
    profile: payload.profile,
    mcpSession: session,
    recentOrders:
      apiUrl && payload.mode !== 'mock'
        ? createHttpRecentOrdersSource({ apiUrl, bearerToken: payload.token })
        : undefined,
  });
  const entry: SessionEntry = {
    sid: payload.sid,
    agent,
    profile: payload.profile,
    isMock: payload.mode === 'mock',
    lastUsed: Date.now(),
    ...(apiUrl && payload.mode === 'real'
      ? {
          stateUrl: `${apiUrl}/api/v1/me/chat-sessions/${encodeURIComponent(payload.sid)}`,
          token: payload.token,
        }
      : {}),
  };
  agents.set(payload.sid, entry);
  evictStale(Date.now());
  return entry;
}

/**
 * The session for this cookie: cached agent, else rebuilt from the cookie's
 * token. `undefined` when there's no valid cookie or the token no longer
 * works (e.g. the in-process mock server restarted).
 */
export async function getExistingSession(
  cookieValue: string | undefined,
): Promise<SessionEntry | undefined> {
  const payload = unseal(cookieValue);
  if (!payload) return undefined;
  const cached = agents.get(payload.sid);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached;
  }
  try {
    return await buildEntry(payload);
  } catch (err) {
    console.warn('[genie-session] could not restore session from cookie:', err);
    return undefined;
  }
}

// ---- accounts ----------------------------------------------------------------

/** Public view of the session cookie (no token), or `undefined` when there's none. */
export function readSessionInfo(cookieValue: string | undefined): SessionInfo | undefined {
  const payload = unseal(cookieValue);
  if (!payload) return undefined;
  return { kind: payload.kind ?? 'guest', email: payload.email, profile: payload.profile };
}

/**
 * The bearer token of an ACCOUNT session, for server-side calls to the Twiggy
 * REST API from route handlers. Never send it to the browser.
 */
export function accountToken(cookieValue: string | undefined): string | undefined {
  const payload = unseal(cookieValue);
  return payload && payload.kind === 'account' ? payload.token : undefined;
}

/** The Twiggy server base URL accounts talk to, or `undefined` (mock / bare MCP URL). */
export function accountApiUrl(): string | undefined {
  const target = resolveMcpTarget();
  return target.isMock ? undefined : target.apiUrl;
}

function dropCachedAgent(cookieValue: string | undefined): void {
  const old = unseal(cookieValue);
  if (!old) return;
  const entry = agents.get(old.sid);
  if (entry) {
    agents.delete(old.sid);
    void entry.agent.close().catch(() => undefined);
  }
}

/**
 * Replaces whatever session the browser had with an account session for
 * `token` (from signup/login). Returns the Set-Cookie value. The agent is
 * built lazily on the next chat request.
 */
export function startAccountSession(
  previousCookie: string | undefined,
  account: { token: string; email: string; profile: UserProfile },
): string {
  if (!accountApiUrl()) {
    throw new Error('Accounts need the real Twiggy server: set TWIGGY_API_URL.');
  }
  dropCachedAgent(previousCookie);
  return cookieHeader(
    seal({
      v: 1,
      sid: randomUUID(),
      mode: 'real',
      token: account.token,
      profile: account.profile,
      kind: 'account',
      email: account.email,
    }),
  );
}

/**
 * Stores a new profile in an account session and drops the cached agent, so
 * the next message is answered with the new profile in Genie's prompt (the
 * server applies the saved profile to tools either way). Returns the
 * Set-Cookie value, or `undefined` if this isn't an account session.
 */
export function updateAccountProfile(
  cookieValue: string | undefined,
  profile: UserProfile,
): string | undefined {
  const payload = unseal(cookieValue);
  if (!payload || payload.kind !== 'account') return undefined;
  dropCachedAgent(cookieValue);
  return cookieHeader(seal({ ...payload, sid: randomUUID(), profile }));
}

/** Logout: closes the cached agent. Send `clearedSessionCookie()` with the response. */
export function endSession(cookieValue: string | undefined): void {
  dropCachedAgent(cookieValue);
}

/** The existing session, or a new one (new user + token) with a Set-Cookie to send back. */
export async function getOrCreateSession(
  cookieValue: string | undefined,
  profile: UserProfile = DEFAULT_DEMO_PROFILE,
): Promise<ResolvedSession> {
  const existing = await getExistingSession(cookieValue);
  if (existing) return { entry: existing };
  const mode = currentMode();
  const payload: SessionCookiePayload = {
    v: 1,
    sid: randomUUID(),
    mode,
    token: await mintSessionToken(mode, profile),
    profile,
    kind: 'guest',
  };
  const entry = await buildEntry(payload);
  return { entry, setCookie: cookieHeader(seal(payload)) };
}

// ---- chat state on the Twiggy server -------------------------------------------

const STATE_TIMEOUT_MS = 5000;

/**
 * Brings the agent up to date with the stored conversation, if the stored copy
 * is at least as far along as this instance's. Best effort: on any failure the
 * agent carries on with what it has (the confirmation gate fails closed).
 */
export async function loadChatState(entry: SessionEntry): Promise<void> {
  if (!entry.stateUrl || !entry.token) return;
  try {
    const res = await fetch(entry.stateUrl, {
      headers: { Authorization: `Bearer ${entry.token}` },
      signal: AbortSignal.timeout(STATE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) return;
    const { state } = (await res.json()) as { state?: { userMessages?: unknown } };
    const remoteCount = typeof state?.userMessages === 'number' ? state.userMessages : -1;
    if (remoteCount >= entry.agent.getState().userMessages) entry.agent.setState(state);
  } catch (err) {
    console.warn('[genie-session] could not load chat state:', err);
  }
}

/** Stores the conversation after a turn. Best effort. */
export async function saveChatState(entry: SessionEntry): Promise<void> {
  if (!entry.stateUrl || !entry.token) return;
  try {
    const res = await fetch(entry.stateUrl, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${entry.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: entry.agent.getState() }),
      signal: AbortSignal.timeout(STATE_TIMEOUT_MS),
    });
    if (!res.ok) console.warn('[genie-session] could not save chat state: HTTP', res.status);
  } catch (err) {
    console.warn('[genie-session] could not save chat state:', err);
  }
}
