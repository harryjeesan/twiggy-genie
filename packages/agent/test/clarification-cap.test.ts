import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectToMcpServer } from '../src/mcp-client';
import { createGenieAgent } from '../src/agent';
import { resetModelCache } from '../src/model';
import type { AgentEvent, TurnModel } from '../src/events';
import { mintTokenViaHttp, startMockServer, type RunningMockServer } from './helpers/mock-server';

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}
const asked = (events: AgentEvent[]) =>
  events.some((e) => e.type === 'meta' && e.kind === 'clarifying-question');

describe('one clarifying question per request', () => {
  let server: RunningMockServer;
  beforeAll(async () => {
    process.env.GENIE_MODEL = 'stub';
    resetModelCache();
    server = await startMockServer();
  });
  afterAll(async () => {
    delete process.env.GENIE_MODEL;
    resetModelCache();
    await server.close();
  });

  it('a still-vague reply to the clarifying question is acted on, not asked again', async () => {
    const profile = { diet: 'veg' as const, allergens: [] as string[], city: 'Delhi' };
    const token = await mintTokenViaHttp(server.url, profile);
    const agent = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
    });

    const t1 = await collect(agent.sendMessage('kuch accha sa khila do'));
    expect(asked(t1)).toBe(true);

    const t2 = await collect(agent.sendMessage('kuch bhi'));
    expect(asked(t2)).toBe(false);
    expect(t2.some((e) => e.type === 'tool-call' && e.name === 'search_restaurants')).toBe(true);

    // A genuinely NEW request after that may ask again.
    const t3 = await collect(agent.sendMessage('something nice'));
    expect(asked(t3)).toBe(true);
    await agent.close();
  });

  it('LLM-style turns (no meta events): a tool-less question counts against the cap', async () => {
    const seen: number[] = [];
    const scripted: TurnModel = {
      async *run(ctx) {
        seen.push(ctx.systemPrompt.includes('You have 1 clarifying question(s) left') ? 1 : 0);
        yield { type: 'text-delta', text: 'What cuisine would you like?' };
        yield { type: 'done' };
      },
    };
    const profile = { diet: 'veg' as const, allergens: [] as string[], city: 'Delhi' };
    const token = await mintTokenViaHttp(server.url, profile);
    const agent = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
      turnModel: scripted,
    });
    await collect(agent.sendMessage('something nice'));
    await collect(agent.sendMessage('anything'));
    expect(seen).toEqual([1, 0]);
    await agent.close();
  });
});
