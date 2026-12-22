// Bearer-auth middleware for /mcp. Resolves `Authorization: Bearer <token>`
// to a user BEFORE any tool runs. Missing/bad token -> 401 with
// WWW-Authenticate, per PLAN.md's "MCP server and confirmation flow" section.
//
// The resolved user is attached to Hono's context var `authedUser`; it is
// then threaded into the MCP SDK's `AuthInfo.extra.user` for this request
// (see index.ts) so tool handlers read it from `extra.authInfo`, never from
// a tool argument. No tool's Zod input schema includes a user id field.

import type { Context, Next } from 'hono';
import type { DomainPort } from './domain/types.js';
import type { AuthedUser } from './domain/types.js';

declare module 'hono' {
  interface ContextVariableMap {
    authedUser: AuthedUser;
  }
}

export function bearerAuth(domain: DomainPort) {
  return async (c: Context, next: Next) => {
    const header = c.req.header('authorization') ?? c.req.header('Authorization');
    const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];

    if (!token) {
      c.header('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_request"');
      return c.json({ error: 'missing bearer token' }, 401);
    }

    const user = await domain.resolveToken(token);
    if (!user) {
      c.header('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"');
      return c.json({ error: 'invalid or expired token' }, 401);
    }

    c.set('authedUser', user);
    await next();
  };
}
