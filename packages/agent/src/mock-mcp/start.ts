/**
 * Standalone runner: `pnpm --filter @twiggy/agent mock-mcp`
 * Starts the mock MCP server on http://localhost:4111/mcp.
 */
import { serve } from '@hono/node-server';
import { createMockMcpApp } from './server';

const PORT = Number(process.env.MOCK_MCP_PORT ?? 4111);
const app = createMockMcpApp();

serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`[mock-mcp] listening on http://localhost:${PORT}`);
  console.log(`[mock-mcp] mint a token:  POST http://localhost:${PORT}/mock/eval-token`);
  console.log(`[mock-mcp] mcp endpoint:  http://localhost:${PORT}/mcp`);
});
