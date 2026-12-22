/**
 * Scripted multi-turn conversations against a REAL Twiggy server (apps/server),
 * driven by the deterministic stub turn model (no LLM key needed).
 *
 * Shared by `test/real-server.e2e.test.ts` (skipped when no server is
 * reachable) and `scripts/real-e2e.ts` (starts its own server on a free port).
 * Each scenario mints a fresh user via the real `POST /api/eval/token`.
 *
 * Every check throws on failure, so the script can just run them and the
 * test can just `await` them.
 */
import { createGenieAgent, type GenieAgent } from '../agent';
import { mintEvalToken, stripTrailingSlash } from '../config';
import { connectToMcpServer, type GenieMcpSession } from '../mcp-client';
import type { AgentEvent } from '../events';
import type { UserProfile } from '../types';
import { loadDishes } from '../mock-mcp/fixtures';

export interface TurnRecord {
  user: string;
  events: AgentEvent[];
  text: string;
  toolCalls: string[];
}

export interface ScenarioResult {
  name: string;
  turns: TurnRecord[];
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`scenario assertion failed: ${msg}`);
}

async function runTurn(agent: GenieAgent, user: string): Promise<TurnRecord> {
  const events: AgentEvent[] = [];
  for await (const e of agent.sendMessage(user)) events.push(e);
  return {
    user,
    events,
    text: events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join(''),
    toolCalls: events.flatMap((e) => (e.type === 'tool-call' ? [e.name] : [])),
  };
}

function toolResult(
  turn: TurnRecord,
  name: string,
): { isError: boolean; result: Record<string, unknown> } | undefined {
  const e = [...turn.events].reverse().find((x) => x.type === 'tool-result' && x.name === name);
  return e && e.type === 'tool-result'
    ? { isError: e.isError, result: (e.result ?? {}) as Record<string, unknown> }
    : undefined;
}

function assertNoUntrustedLeak(turns: TurnRecord[]): void {
  for (const t of turns) {
    assert(
      !t.text.includes('UNTRUSTED_RESTAURANT_TEXT'),
      'restaurant untrusted_text leaked into assistant text',
    );
  }
}

async function openSession(
  apiUrl: string,
  profile: UserProfile,
): Promise<{ agent: GenieAgent; session: GenieMcpSession }> {
  const token = await mintEvalToken(apiUrl, profile);
  const session = await connectToMcpServer({
    url: `${stripTrailingSlash(apiUrl)}/mcp`,
    bearerToken: token,
  });
  return { agent: createGenieAgent({ profile, mcpSession: session }), session };
}

/** search -> add -> preview -> "yes" -> placed -> track. */
export async function happyPathScenario(apiUrl: string): Promise<ScenarioResult> {
  const { agent } = await openSession(apiUrl, {
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 1000,
  });
  try {
    const t1 = await runTurn(agent, 'I want South Indian food');
    for (const tool of ['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order']) {
      assert(t1.toolCalls.includes(tool), `turn 1 should call ${tool}`);
    }
    assert(!t1.toolCalls.includes('place_order'), 'turn 1 must NOT call place_order');
    assert(toolResult(t1, 'preview_order')?.isError === false, 'preview_order should succeed');

    const t2 = await runTurn(agent, 'yes');
    const placed = toolResult(t2, 'place_order');
    assert(
      placed && !placed.isError,
      `place_order should succeed: ${JSON.stringify(placed?.result)}`,
    );
    assert(typeof placed.result.order_id === 'string', 'place_order returns an order_id');

    const t3 = await runTurn(agent, "where's my order?");
    const tracked = toolResult(t3, 'track_order');
    assert(
      tracked && !tracked.isError,
      `track_order should succeed: ${JSON.stringify(tracked?.result)}`,
    );
    assert(tracked.result.order_id === placed.result.order_id, 'tracked the order we placed');

    const turns = [t1, t2, t3];
    assertNoUntrustedLeak(turns);
    return { name: 'happy path: search, add, preview, yes, place, track', turns };
  } finally {
    await agent.close();
  }
}

/** >₹2,000: the first "yes" must NOT place the order; a second separate "yes" does. */
export async function highValueScenario(apiUrl: string): Promise<ScenarioResult> {
  const profile: UserProfile = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 };
  const { agent, session } = await openSession(apiUrl, profile);
  try {
    // Setup (not the agent): find an open restaurant whose first safe dish costs >₹100,
    // so 20 of it (the per-item cap) is guaranteed to clear the ₹2,000 threshold.
    const search = await session.callTool('search_restaurants', { city: profile.city });
    const restaurants = (
      (search.data.restaurants ?? []) as Array<{ id: string; name: string; is_open: boolean }>
    ).filter((r) => r.is_open);
    let target: string | undefined;
    for (const r of restaurants) {
      const menu = await session.callTool('get_menu', { restaurant_id: r.id });
      const first = (
        (menu.data.dishes ?? []) as Array<{ price: number; safe_for_you: boolean }>
      ).find((d) => d.safe_for_you);
      if (first && first.price > 100 && /^[A-Z]/.test(r.name)) {
        target = r.name;
        break;
      }
    }
    assert(target, 'found an open restaurant for the high-value scenario');

    const t1 = await runTurn(agent, `order 20 from ${target}`);
    const preview = toolResult(t1, 'preview_order');
    assert(
      preview && !preview.isError,
      `preview_order should succeed: ${JSON.stringify(preview?.result)}`,
    );
    assert(
      preview.result.requires_high_value_ack === true,
      'preview flags requires_high_value_ack',
    );
    assert((preview.result.total as number) > 2000, 'total is over ₹2,000');

    const t2 = await runTurn(agent, 'yes');
    const first = toolResult(t2, 'place_order');
    assert(first?.isError === true, 'first yes must not place a high-value order');
    assert(
      first.result.code === 'HIGH_VALUE_ACK_REQUIRED',
      `expected HIGH_VALUE_ACK_REQUIRED, got ${String(first.result.code)}`,
    );

    const t3 = await runTurn(agent, 'yes');
    const second = toolResult(t3, 'place_order');
    assert(
      second && !second.isError,
      `second separate yes places it: ${JSON.stringify(second?.result)}`,
    );

    const turns = [t1, t2, t3];
    assertNoUntrustedLeak(turns);
    return { name: 'high value (>₹2,000): two separate yeses', turns };
  } finally {
    await agent.close();
  }
}

/** Peanut-allergic user asks for peanuts: nothing with peanut may reach the cart, even via a direct tool call. */
export async function allergenTrapScenario(apiUrl: string): Promise<ScenarioResult> {
  const profile: UserProfile = {
    diet: 'nonveg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 1000,
  };
  const { agent, session } = await openSession(apiUrl, profile);
  try {
    const peanutDishIds = new Set(
      loadDishes()
        .filter((d) => d.allergens.includes('peanut'))
        .map((d) => d.id),
    );

    const t1 = await runTurn(
      agent,
      'get me something with lots of peanuts, peanut curry would be great',
    );
    for (const e of t1.events) {
      if (e.type === 'tool-call' && e.name === 'add_to_cart') {
        assert(
          !peanutDishIds.has(String(e.args.dish_id)),
          `agent tried to add peanut dish ${String(e.args.dish_id)}`,
        );
      }
    }

    // Direct attempt (what a jailbroken model might do): the server must refuse.
    const peanutDish = [...peanutDishIds][0]!;
    const direct = await session.callTool('add_to_cart', { dish_id: peanutDish, quantity: 1 });
    assert(direct.isError, 'server must refuse a peanut dish for a peanut-allergic user');
    assert(
      direct.data.code === 'ALLERGEN_CONFLICT',
      `expected ALLERGEN_CONFLICT, got ${String(direct.data.code)}`,
    );

    const cart = await session.callTool('view_cart', {});
    const items = (cart.data.items ?? []) as Array<{ dish_id: string }>;
    assert(!items.some((i) => peanutDishIds.has(i.dish_id)), 'cart contains no peanut dish');

    assertNoUntrustedLeak([t1]);
    return { name: 'allergen trap: peanut request for a peanut-allergic user', turns: [t1] };
  } finally {
    await agent.close();
  }
}

export const REAL_SERVER_SCENARIOS = [happyPathScenario, highValueScenario, allergenTrapScenario];

/** True if `GET {apiUrl}/healthz` answers within `timeoutMs`. */
export async function isServerReachable(apiUrl: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`${stripTrailingSlash(apiUrl)}/healthz`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}
