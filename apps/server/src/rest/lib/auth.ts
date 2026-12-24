/**
 * Bearer-token auth for REST. Per docs/PLAN.md ("Auth... Same bearer format works for
 * humans and the eval endpoint"), this layer uses ONE opaque per-user token type for
 * everything — signup/login, POST /me/tokens, and POST /api/eval/token all mint the
 * same kind of token, stored hashed in `api_tokens`, usable directly as the MCP
 * `Authorization: Bearer <token>` header too (service.ts's `resolveToken` has the exact
 * signature apps/server/src/mcp/domain/types.ts's `DomainPort.resolveToken` expects).
 *
 * DEVIATION flagged from docs/PLAN.md's stack table ("JWT access tokens; opaque
 * per-user API tokens for MCP" — i.e. two token types): only the single opaque-token
 * scheme is implemented. `jose` remains a listed dependency in apps/server/package.json
 * (added by Team 6) but is unused here. If Team 3 (Genie web) wants short-lived JWT
 * browser sessions distinct from the long-lived MCP token, that can be layered onto
 * /auth/login without changing this file's contract.
 */
import type { Context, Next } from 'hono';
import { createRepository } from '@twiggy/db';
import { resolveToken } from './service.js';
import type { AuthedUser } from './types.js';

export { hashToken, generateOpaqueToken } from './tokenHash.js';

export function extractBearerToken(c: Context): string | null {
  const header = c.req.header('authorization');
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

declare module 'hono' {
  interface ContextVariableMap {
    authedUser: AuthedUser;
  }
}

/** Required auth: rejects with 401 + WWW-Authenticate if the bearer token is missing/invalid. */
export async function requireAuth(c: Context, next: Next) {
  const token = extractBearerToken(c);
  if (!token) {
    c.header('WWW-Authenticate', 'Bearer');
    return c.json({ code: 'UNAUTHORIZED', message: 'Missing bearer token' }, 401);
  }
  const repo = createRepository();
  const user = await resolveToken(repo, token);
  if (!user) {
    c.header('WWW-Authenticate', 'Bearer');
    return c.json({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' }, 401);
  }
  c.set('authedUser', user);
  await next();
}

/** Optional auth (catalogue browsing): resolves the token if present, never rejects. */
export async function optionalAuth(c: Context, next: Next) {
  const token = extractBearerToken(c);
  if (token) {
    const repo = createRepository();
    const user = await resolveToken(repo, token);
    if (user) c.set('authedUser', user);
  }
  await next();
}
