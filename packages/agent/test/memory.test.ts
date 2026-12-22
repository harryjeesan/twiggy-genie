import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createHttpRecentOrdersSource,
  createStaticRecentOrdersSource,
  parseRecentOrders,
  suggestUsual,
  type RecentOrder,
} from '../src/memory';
import { connectToMcpServer } from '../src/mcp-client';
import { createGenieAgent } from '../src/agent';
import { resetModelCache } from '../src/model';
import type { AgentEvent } from '../src/events';
import { loadDishes, loadRestaurants } from '../src/mock-mcp/fixtures';
import { mintTokenViaHttp, startMockServer, type RunningMockServer } from './helpers/mock-server';

const orders: RecentOrder[] = [
  {
    order_id: 'o3',
    restaurant_id: 'R002',
    restaurant_name: 'B',
    items: [{ dish_id: 'D0100', name: 'Idli', quantity: 2 }],
  },
  {
    order_id: 'o2',
    restaurant_id: 'R001',
    restaurant_name: 'A',
    items: [{ dish_id: 'D0001', name: 'Dosa', quantity: 1 }],
  },
  {
    order_id: 'o1',
    restaurant_id: 'R001',
    restaurant_name: 'A',
    items: [{ dish_id: 'D0002', name: 'Vada', quantity: 1 }],
  },
];

describe('G2 memory', () => {
  it('suggests the most frequent restaurant, items from its latest order', () => {
    const s = suggestUsual(orders)!;
    expect(s.restaurant_id).toBe('R001');
    expect(s.timesOrdered).toBe(2);
    expect(s.items.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(s.text).toContain('your usual from A');
  });

  it('no history -> no suggestion', () => {
    expect(suggestUsual([])).toBeUndefined();
  });

  it('parses tolerant payload shapes and caps at 5', () => {
    const parsed = parseRecentOrders({
      orders: [
        {
          id: 'x',
          restaurant: { id: 'R001', name: 'A' },
          items: [{ dish_id: 'D0001', name: 'Dosa', qty: 3 }],
        },
        { junk: true },
        ...Array.from({ length: 6 }, (_, i) => ({
          order_id: `o${i}`,
          restaurant_id: 'R1',
          restaurant_name: 'N',
          items: [{ dish_id: 'D1', name: 'n' }],
        })),
      ],
    });
    expect(parsed).toHaveLength(5);
    expect(parsed[0]).toMatchObject({
      order_id: 'x',
      restaurant_id: 'R001',
      items: [{ quantity: 3 }],
    });
  });

  it('HTTP source degrades to [] on 404 and network errors', async () => {
    const notFound = createHttpRecentOrdersSource({
      apiUrl: 'http://h',
      bearerToken: 't',
      fetchImpl: (async () => new Response('Not Found', { status: 404 })) as typeof fetch,
    });
    expect(await notFound.getRecentOrders()).toEqual([]);
    const broken = createHttpRecentOrdersSource({
      apiUrl: 'http://h',
      bearerToken: 't',
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    });
    expect(await broken.getRecentOrders()).toEqual([]);
  });

  it('HTTP source sends the bearer token and parses the response', async () => {
    let seen: { url?: string; auth?: string } = {};
    const src = createHttpRecentOrdersSource({
      apiUrl: 'http://h/',
      bearerToken: 'tok',
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, auth: (init.headers as Record<string, string>).Authorization };
        return new Response(JSON.stringify(orders), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await src.getRecentOrders()).toHaveLength(3);
    expect(seen).toEqual({ url: 'http://h/api/v1/me/recent-orders', auth: 'Bearer tok' });
  });
});

describe("'my usual' flow (stub model, mock MCP server)", () => {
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

  it("greets with the usual, re-adds it on 'my usual', previews, and still needs a yes", async () => {
    const profile = {
      diet: 'veg' as const,
      allergens: [] as string[],
      city: 'Bengaluru',
      budget: 2000,
    };
    const r = loadRestaurants().find((x) => x.city === 'Bengaluru' && x.is_open)!;
    const dish = loadDishes().find(
      (d) => d.restaurant_id === r.id && d.veg_type === 'veg' && d.allergens.length === 0,
    )!;
    const token = await mintTokenViaHttp(server.url, profile);
    const agent = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
      recentOrders: createStaticRecentOrdersSource([
        {
          order_id: 'o1',
          restaurant_id: r.id,
          restaurant_name: r.name,
          items: [{ dish_id: dish.id, name: dish.name, quantity: 2 }],
        },
      ]),
    });

    const greeting = await agent.getSessionGreeting();
    expect(greeting?.restaurant_name).toBe(r.name);

    const events: AgentEvent[] = [];
    for await (const e of agent.sendMessage('my usual please')) events.push(e);
    const calls = events.flatMap((e) => (e.type === 'tool-call' ? [e] : []));
    expect(calls.map((c) => c.name)).toEqual(['add_to_cart', 'preview_order']);
    expect(calls[0]!.args).toMatchObject({ dish_id: dish.id, quantity: 2, replace_cart: true });
    expect(calls.map((c) => c.name)).not.toContain('place_order');
    expect(agent.gateState.lastPreview).toBeDefined();
    await agent.close();
  });

  it('no memory source -> polite fallback, no tool calls', async () => {
    const profile = { diet: 'veg' as const, allergens: [] as string[], city: 'Pune' };
    const token = await mintTokenViaHttp(server.url, profile);
    const agent = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
    });
    expect(await agent.getSessionGreeting()).toBeUndefined();
    await agent.close();
  });
  it('a rebuilt agent still tracks the last order, looked up from the server', async () => {
    const profile = {
      diet: 'veg' as const,
      allergens: [] as string[],
      city: 'Bengaluru',
      budget: 2000,
    };
    const token = await mintTokenViaHttp(server.url, profile);
    const first = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
    });
    const placed: AgentEvent[] = [];
    for await (const e of first.sendMessage('something veg under 400')) placed.push(e);
    for await (const e of first.sendMessage('yes')) placed.push(e);
    const placeResult = placed.find((e) => e.type === 'tool-result' && e.name === 'place_order');
    const orderId = (placeResult as { result?: { order_id?: string } } | undefined)?.result
      ?.order_id;
    expect(orderId).toBeTruthy();
    await first.close();

    // Same user, brand-new agent (new serverless instance / cold start): no in-memory order id.
    const rebuilt = createGenieAgent({
      profile,
      mcpSession: await connectToMcpServer({ url: server.mcpUrl, bearerToken: token }),
      recentOrders: createStaticRecentOrdersSource([
        { order_id: orderId!, restaurant_id: 'R001', restaurant_name: 'A', items: [] },
      ]),
    });
    const events: AgentEvent[] = [];
    for await (const e of rebuilt.sendMessage('wheres my order?')) events.push(e);
    const track = events.find((e) => e.type === 'tool-call' && e.name === 'track_order');
    expect(track && track.type === 'tool-call' ? track.args : undefined).toMatchObject({
      order_id: orderId,
    });
    await rebuilt.close();
  });
});
