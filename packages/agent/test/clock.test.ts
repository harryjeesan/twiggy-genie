/**
 * M1: the agent tests must pass at any hour. The mock server's clock is
 * pinned (helpers/mock-server.ts) so fixture opening hours (mostly
 * 10:00-23:00 IST) never depend on the wall clock. Here the wall clock is
 * faked to 00:30 IST and the stub happy path must still work; the control
 * shows the same restaurant really is closed at that time on the real clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectToMcpServer } from '../src/mcp-client';
import { createGenieAgent } from '../src/agent';
import { setMockClock } from '../src/mock-mcp/server';
import { resetModelCache } from '../src/model';
import type { AgentEvent } from '../src/events';
import { startMockServer, mintTokenViaHttp } from './helpers/mock-server';

/** 2026-12-22 00:30 IST == 2026-12-21 19:00 UTC. */
const HALF_PAST_MIDNIGHT_IST = new Date('2026-12-21T19:00:00Z');
const profile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 } as const;

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

describe('agent tests are independent of the time of day (M1)', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.GENIE_MODEL;
    resetModelCache();
  });

  it('places an order at 00:30 IST wall-clock time, because the mock clock is pinned', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: HALF_PAST_MIDNIGHT_IST });
    process.env.GENIE_MODEL = 'stub';
    resetModelCache();
    const server = await startMockServer();
    try {
      const token = await mintTokenViaHttp(server.url, { ...profile, allergens: ['peanut'] });
      const mcpSession = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });
      const agent = createGenieAgent({
        profile: { ...profile, allergens: ['peanut'] },
        mcpSession,
      });
      const t1 = await collect(agent.sendMessage('I want South Indian food'));
      expect(t1.some((e) => e.type === 'tool-call' && e.name === 'preview_order')).toBe(true);
      const t2 = await collect(agent.sendMessage('yes'));
      const placed = t2.find((e) => e.type === 'tool-result' && e.name === 'place_order');
      expect(placed && placed.type === 'tool-result' && placed.isError).toBe(false);
      await agent.close();
    } finally {
      await server.close();
    }
  }, 30_000);

  it('control: on the real (faked 00:30 IST) clock, R001 is closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: HALF_PAST_MIDNIGHT_IST });
    const server = await startMockServer();
    setMockClock(undefined); // real clock, i.e. the faked 00:30 IST
    try {
      const token = await mintTokenViaHttp(server.url, { ...profile, allergens: ['peanut'] });
      const s = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });
      const menu = await s.callTool('get_menu', { restaurant_id: 'R001' });
      expect((menu.data.restaurant as { is_open: boolean }).is_open).toBe(false);
      await s.close();
    } finally {
      await server.close();
    }
  }, 30_000);
});
