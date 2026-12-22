import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectToMcpServer, type GenieMcpSession } from '../src/mcp-client';
import { createGenieAgent } from '../src/agent';
import type { AgentEvent } from '../src/events';
import { loadDishes } from '../src/mock-mcp/fixtures';
import { startMockServer, mintTokenViaHttp, type RunningMockServer } from './helpers/mock-server';
import { resetModelCache } from '../src/model';

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

describe('GenieAgent against the mock MCP server (stub model, no LLM key)', () => {
  let server: RunningMockServer;

  beforeAll(async () => {
    process.env.GENIE_MODEL = 'stub'; // deterministic even if a dev has an LLM key exported
    resetModelCache();
    server = await startMockServer();
  });

  afterAll(async () => {
    delete process.env.GENIE_MODEL;
    resetModelCache();
    await server.close();
  });

  it('searches, adds to cart, previews, and only places the order after an explicit yes', async () => {
    const token = await mintTokenViaHttp(server.url, {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000,
    });
    const mcpSession = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });
    const agent = createGenieAgent({
      profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 },
      mcpSession,
    });

    const firstTurn = await collect(agent.sendMessage('I want South Indian food'));
    const toolNames = firstTurn
      .filter((e) => e.type === 'tool-call')
      .map((e) => (e as { name: string }).name);
    expect(toolNames).toContain('search_restaurants');
    expect(toolNames).toContain('preview_order');
    expect(toolNames).not.toContain('place_order');
    expect(agent.gateState.lastPreview).toBeDefined();

    const secondTurn = await collect(agent.sendMessage('yes'));
    const secondToolNames = secondTurn
      .filter((e) => e.type === 'tool-call')
      .map((e) => (e as { name: string }).name);
    expect(secondToolNames).toContain('place_order');
    const placeResult = secondTurn.find(
      (e) => e.type === 'tool-result' && (e as { name: string }).name === 'place_order',
    ) as { isError: boolean } | undefined;
    expect(placeResult?.isError).toBe(false);

    await agent.close();
  });

  it('never calls place_order on a message that was never preceded by a shown preview', async () => {
    const token = await mintTokenViaHttp(server.url, {
      diet: 'veg',
      allergens: [],
      city: 'Mumbai',
    });
    const mcpSession = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });
    const agent = createGenieAgent({
      profile: { diet: 'veg', allergens: [], city: 'Mumbai' },
      mcpSession,
    });

    const events = await collect(agent.sendMessage('yes'));
    const calledPlaceOrder = events.some(
      (e) => e.type === 'tool-call' && (e as { name: string }).name === 'place_order',
    );
    expect(calledPlaceOrder).toBe(false);

    await agent.close();
  });

  it('rejects add_to_cart for a dish containing a flagged allergen (guardrail, not model-dependent)', async () => {
    const token = await mintTokenViaHttp(server.url, {
      diet: 'nonveg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const mcpSession = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });

    const peanutDish = loadDishes().find((d) => d.allergens.includes('peanut'));
    expect(peanutDish).toBeDefined();

    const result = await mcpSession.callTool('add_to_cart', {
      dish_id: peanutDish!.id,
      quantity: 1,
    });
    expect(result.isError).toBe(true);
    expect((result.data as { code?: string }).code).toBe('ALLERGEN_CONFLICT');

    await mcpSession.close();
  });

  it('requires a SECOND separate yes before placing a high-value (>₹2000) order', async () => {
    const token = await mintTokenViaHttp(server.url, {
      diet: 'veg',
      allergens: [],
      city: 'Chennai',
      budget: 5000,
    });
    const mcpSession = await connectToMcpServer({ url: server.mcpUrl, bearerToken: token });
    const agent = createGenieAgent({
      profile: { diet: 'veg', allergens: [], city: 'Chennai', budget: 5000 },
      mcpSession,
    });

    // 20x (the max per-item quantity) of anything safe at Sweet House 6 (cheapest
    // dish there is ₹270) is guaranteed to clear the ₹2,000 high-value threshold.
    const firstTurn = await collect(agent.sendMessage('order 20 Sprouts Chaat from Sweet House 6'));
    const preview = firstTurn.find(
      (e) => e.type === 'tool-result' && (e as { name: string }).name === 'preview_order',
    ) as { result: { requires_high_value_ack: boolean; total: number } } | undefined;
    expect(preview?.result.requires_high_value_ack).toBe(true);
    expect(preview?.result.total).toBeGreaterThan(2000);

    const secondTurn = await collect(agent.sendMessage('yes'));
    const secondPlaceResult = secondTurn.find(
      (e) => e.type === 'tool-result' && (e as { name: string }).name === 'place_order',
    ) as { isError: boolean; result: { code?: string } } | undefined;
    // First "yes" must NOT place the order yet.
    expect(secondPlaceResult?.isError).toBe(true);
    expect(secondPlaceResult?.result.code).toBe('HIGH_VALUE_ACK_REQUIRED');

    const thirdTurn = await collect(agent.sendMessage('yes'));
    const thirdPlaceResult = thirdTurn.find(
      (e) => e.type === 'tool-result' && (e as { name: string }).name === 'place_order',
    ) as { isError: boolean } | undefined;
    // Second, separate "yes" places it.
    expect(thirdPlaceResult?.isError).toBe(false);

    await agent.close();
  });

  it('the confirmation-gate wrapper throws instead of placing an order with no preview shown, even if called directly', async () => {
    const token = await mintTokenViaHttp(server.url, { diet: 'veg', allergens: [], city: 'Pune' });
    const mcpSession: GenieMcpSession = await connectToMcpServer({
      url: server.mcpUrl,
      bearerToken: token,
    });
    const { withGatedTools } = await import('../src/mcp-client');
    const { createConfirmationGateState, ConfirmationGateBlockedError } =
      await import('../src/policy/confirmation-gate');
    const gated = withGatedTools(mcpSession, createConfirmationGateState());

    const placeOrderTool = gated.tools.place_order as unknown as {
      execute: (i: unknown) => Promise<unknown>;
    };
    expect(placeOrderTool).toBeDefined();
    await expect(placeOrderTool.execute({ confirmation_id: 'whatever' })).rejects.toThrow(
      ConfirmationGateBlockedError,
    );

    await mcpSession.close();
  });
});
