// Owned by Team 2 (Twiggy MCP server). Mounts the Streamable HTTP /mcp
// handler on this app. Keep the export name/shape (`mcpApp`, a Hono
// instance) stable — apps/server/src/index.ts imports it as-is, so you never
// need to touch the bootstrap file.
//
// Every request is handled in STATELESS mode: a fresh McpServer + a fresh
// WebStandardStreamableHTTPServerTransport are created per HTTP request (the
// SDK's documented pattern for this transport — see its own
// examples/server/honoWebStandardStreamableHttp.ts). This keeps per-user
// state isolation trivial: nothing about one request's tool registrations
// can leak into another's, since they're different closures over a
// server-resolved `AuthedUser` built fresh each time.
//
// Auth: `bearerAuth` (./auth.ts) resolves `Authorization: Bearer <token>` to
// a user BEFORE this handler runs at all — a missing/invalid token never
// reaches the MCP protocol layer, let alone a tool. The resolved user is
// threaded into the SDK's own `AuthInfo.extra.user` so every tool handler
// reads it from `extra.authInfo`, never from a model-supplied argument.

import { Hono } from 'hono';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { createRepository } from '@twiggy/db';
import { bearerAuth } from './auth.js';
import { createRealDomainPort } from '../rest/lib/domainPortAdapter.js';
import { registerTools } from './tools/register.js';
import type { DomainPort } from './domain/types.js';

// Real domain, wired at integration time (was Team 2's createFakeDomain() stub).
// createRepository() picks DrizzleRepository when DATABASE_URL is set, else falls
// back to the in-memory MemoryRepository Team 1 verified against live smoke tests.
const domain: DomainPort = createRealDomainPort(createRepository());

export const mcpApp = new Hono();

mcpApp.use('*', bearerAuth(domain));

// No server-to-client SSE stream: in stateless mode there is nothing to push, and on
// serverless hosting an open GET stream just holds a function instance until its time
// limit. The MCP spec allows declining it with 405; clients then use POST only.
mcpApp.get('/', (c) =>
  c.json(
    {
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed: this server has no SSE stream; use POST.',
      },
      id: null,
    },
    405,
    { Allow: 'POST, DELETE' },
  ),
);

mcpApp.all('/', async (c) => {
  const user = c.get('authedUser'); // guaranteed set: bearerAuth already ran and would have short-circuited with 401 otherwise.

  const authInfo: AuthInfo = {
    token: 'redacted', // never echo the raw bearer token back into protocol objects
    clientId: user.userId,
    scopes: [],
    extra: { user },
  };

  const server = new McpServer({
    name: 'twiggy-mcp',
    version: process.env.APP_VERSION ?? process.env.npm_package_version ?? '0.0.0',
  });
  registerTools(server, domain);

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless: no MCP session tracking needed, auth is per-request via the bearer token
  });
  await server.connect(transport);

  return transport.handleRequest(c.req.raw, { authInfo });
});
