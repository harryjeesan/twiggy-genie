import { serve, type ServerType } from '@hono/node-server';
import {
  createMockMcpApp,
  istClockAt,
  resetMockState,
  setMockClock,
  type MockClock,
} from '../../src/mock-mcp/server';

/** Lunchtime IST: every fixture restaurant with normal hours (10:00-23:00) is open. */
export const TEST_IST_TIME = '12:30';

export interface RunningMockServer {
  url: string;
  mcpUrl: string;
  close: () => Promise<void>;
}

/**
 * Starts the mock MCP server on a free port with its clock pinned to
 * `TEST_IST_TIME` (M1: results never depend on the hour the suite runs).
 */
export async function startMockServer(
  opts: { clock?: MockClock } = {},
): Promise<RunningMockServer> {
  resetMockState();
  setMockClock(opts.clock ?? istClockAt(TEST_IST_TIME));
  const app = createMockMcpApp();
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0 }, () => resolve(s));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const url = `http://localhost:${port}`;
  return {
    url,
    mcpUrl: `${url}/mcp`,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((err) => {
          setMockClock(undefined);
          if (err) reject(err);
          else resolve();
        }),
      ),
  };
}

export async function mintTokenViaHttp(
  baseUrl: string,
  input: { diet: string; allergens?: string[]; city: string; budget?: number },
): Promise<string> {
  const res = await fetch(`${baseUrl}/mock/eval-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`mint token failed: ${res.status}`);
  const body = (await res.json()) as { token: string };
  return body.token;
}
