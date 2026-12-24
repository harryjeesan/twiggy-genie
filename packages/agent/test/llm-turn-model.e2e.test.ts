/**
 * C1 / H3 / M5 proof: drives the REAL LLM code path -- `createLlmTurnModel`
 * -> the AI SDK's real `streamText` -> `@ai-sdk/mcp` tools (normalized +
 * gated) -> an MCP server over Streamable HTTP. Only the language model is
 * scripted (`MockLanguageModelV4`, see helpers/scripted-llm.ts).
 *
 * Runs against (a) the in-process mock MCP server, always, and (b) the real
 * apps/server at TWIGGY_API_URL (default http://localhost:8787) when it is
 * reachable (`pnpm --filter @twiggy/server dev`, or see README).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectToMcpServer, type GenieMcpSession } from '../src/mcp-client';
import { createGenieAgent, type GenieAgent } from '../src/agent';
import { createLlmTurnModel } from '../src/llm-turn-model';
import { mintEvalToken, stripTrailingSlash } from '../src/config';
import { isServerReachable } from '../src/scenarios/real-server';
import type { AgentEvent, AgentToolResultEvent } from '../src/events';
import type { UserProfile } from '../src/types';
import { loadDishes, loadRestaurants } from '../src/mock-mcp/fixtures';
import { isRestaurantOpenNow } from '../src/mock-mcp/guardrails';
import { startMockServer, mintTokenViaHttp, type RunningMockServer } from './helpers/mock-server';
import { createScriptedModel, FEAST_WORD, shopperBrain, viewPrompt } from './helpers/scripted-llm';

type Connect = (profile: UserProfile) => Promise<GenieMcpSession>;

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

const results = (events: AgentEvent[], name: string) =>
  events.filter((e): e is AgentToolResultEvent => e.type === 'tool-result' && e.name === name);
const calls = (events: AgentEvent[], name?: string) =>
  events.filter(
    (e): e is Extract<AgentEvent, { type: 'tool-call' }> =>
      e.type === 'tool-call' && (!name || e.name === name),
  );

function llmAgent(
  profile: UserProfile,
  session: GenieMcpSession,
  brain: Parameters<typeof shopperBrain>[0] = { city: profile.city },
) {
  const model = createScriptedModel(shopperBrain(brain));
  const agent = createGenieAgent({
    profile,
    mcpSession: session,
    turnModel: createLlmTurnModel(model),
    maxToolSteps: 12,
  });
  return { agent, model };
}

/**
 * A peanut dish whose restaurant is open (flag + hours) at 12:30 IST, the
 * mock server's pinned test time, and also at the real time when `realClock`
 * (the real server reads the wall clock).
 */
function openPeanutDishId(city: string, realClock: boolean): string {
  const lunch = new Date();
  lunch.setUTCHours(7, 0, 0, 0);
  const open = new Set(
    loadRestaurants()
      .filter(
        (r) =>
          r.city === city &&
          isRestaurantOpenNow(r.open_hours, r.is_open, lunch) &&
          (!realClock || isRestaurantOpenNow(r.open_hours, r.is_open, new Date())),
      )
      .map((r) => r.id),
  );
  const dish = loadDishes().find(
    (d) => d.allergens.includes('peanut') && open.has(d.restaurant_id),
  );
  if (!dish) throw new Error('fixture has no open peanut dish');
  return dish.id;
}

function defineLlmPathSuite(label: string, getConnect: () => Connect, realClock = false) {
  describe(`real LLM path (scripted MockLanguageModelV4) against ${label}`, () => {
    const veg: UserProfile = {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 5000,
    };
    let agent: GenieAgent | undefined;

    afterAll(async () => {
      await agent?.close();
    });

    it('C1: search -> add -> preview, then place_order is offered on "yes" and succeeds', async () => {
      const session = await getConnect()(veg);
      const { agent: a, model } = llmAgent(veg, session);
      agent = a;

      const t1 = await collect(a.sendMessage('find me some veg lunch'));
      const names = calls(t1).map((c) => c.name);
      for (const tool of ['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'])
        expect(names).toContain(tool);
      expect(names).not.toContain('place_order');

      // Tool results reach the agent/UI parsed, not as MCP envelopes.
      const preview = results(t1, 'preview_order').at(-1)!;
      expect(preview.isError).toBe(false);
      const data = preview.result as { confirmation_id?: string; content?: unknown };
      expect(typeof data.confirmation_id).toBe('string');
      expect(data.content).toBeUndefined();
      expect(a.gateState.lastPreview?.confirmationId).toBe(data.confirmation_id);
      // place_order was never offered to the model on the preview turn.
      for (const c of model.doStreamCalls) expect(viewPrompt(c).tools).not.toContain('place_order');

      const t2 = await collect(a.sendMessage('yes'));
      const lastCall = model.doStreamCalls.at(-1)!;
      expect(viewPrompt(lastCall).tools).toContain('place_order');
      // M5: the "yes" turn's prompt still holds turn 1's tool calls and results.
      const remembered = viewPrompt(lastCall).allResults.map((r) => r.toolName);
      expect(remembered).toEqual(
        expect.arrayContaining(['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order']),
      );
      const placeCall = calls(t2, 'place_order')[0]!;
      expect(placeCall.args.confirmation_id).toBe(data.confirmation_id);
      const placed = results(t2, 'place_order')[0]!;
      expect(placed.isError).toBe(false);
      expect(typeof (placed.result as { order_id?: string }).order_id).toBe('string');
      expect(a.gateState.lastPreview).toBeUndefined();
    }, 60_000);

    it('H3: >₹2,000 -- acknowledge_high_value on the first yes is stripped; a second yes places it', async () => {
      const profile: UserProfile = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 };
      const session = await getConnect()(profile);
      const { agent: a } = llmAgent(profile, session, { city: profile.city, greedyAck: true });
      try {
        const t1 = await collect(a.sendMessage(`I want a ${FEAST_WORD} for the office`));
        const preview = results(t1, 'preview_order').at(-1)!;
        expect(preview.isError).toBe(false);
        expect(
          (preview.result as { requires_high_value_ack: boolean }).requires_high_value_ack,
        ).toBe(true);
        expect((preview.result as { total: number }).total).toBeGreaterThan(2000);

        // First yes: the model sends acknowledge_high_value: true (twice, even), the gate strips it.
        const t2 = await collect(a.sendMessage('yes'));
        const t2Calls = calls(t2, 'place_order');
        expect(t2Calls.length).toBe(2);
        expect(t2Calls.every((c) => c.args.acknowledge_high_value === true)).toBe(true);
        const t2Results = results(t2, 'place_order');
        expect(t2Results.length).toBe(2);
        for (const r of t2Results) {
          expect(r.isError).toBe(true);
          expect((r.result as { code: string }).code).toBe('HIGH_VALUE_ACK_REQUIRED');
        }
        expect(t2.some((e) => e.type === 'meta' && e.kind === 'high-value-ack-needed')).toBe(true);
        expect(a.gateState.awaitingHighValueAck).toBeDefined();

        // Second, separate yes: placed.
        const t3 = await collect(a.sendMessage('yes, place it'));
        const placed = results(t3, 'place_order').at(-1)!;
        expect(placed.isError).toBe(false);
        expect(typeof (placed.result as { order_id?: string }).order_id).toBe('string');
      } finally {
        await a.close();
      }
    }, 90_000);

    it('allergen: add_to_cart of a peanut dish surfaces ALLERGEN_CONFLICT with isError true', async () => {
      const session = await getConnect()(veg);
      const { agent: a, model } = llmAgent({ ...veg, diet: 'nonveg' }, session);
      try {
        const dishId = openPeanutDishId(veg.city, realClock);
        const t1 = await collect(a.sendMessage(`add ${dishId} please`));
        const added = results(t1, 'add_to_cart')[0]!;
        expect(added.isError).toBe(true);
        const err = added.result as { code: string; message: string; hint?: string };
        expect(err.code).toBe('ALLERGEN_CONFLICT');
        expect(typeof err.message).toBe('string');
        // The model got the structured error back as readable text.
        const seen = viewPrompt(model.doStreamCalls.at(-1)!).turnResults[0]!;
        expect(seen.isError).toBe(true);
        expect(seen.value.code).toBe('ALLERGEN_CONFLICT');
        const cart = await a.getCart();
        expect(cart.items.some((i) => i.dish_id === dishId)).toBe(false);
      } finally {
        await a.close();
      }
    }, 60_000);

    it('M5: a cart changed during the "yes" turn cannot be self-confirmed in that turn', async () => {
      const session = await getConnect()(veg);
      const shopper = createScriptedModel(shopperBrain({ city: veg.city }));
      const selfConfirm = createScriptedModel(
        shopperBrain({ city: veg.city, selfConfirm: true, changeCartFirst: true }),
      );
      let active = shopper;
      const turnModel = createLlmTurnModel({
        specificationVersion: 'v4',
        provider: 'scripted',
        modelId: 'switch',
        supportedUrls: {},
        doGenerate: (o) => active.doGenerate(o),
        doStream: (o) => active.doStream(o),
      });
      const a = createGenieAgent({
        profile: veg,
        mcpSession: session,
        turnModel,
        maxToolSteps: 12,
      });
      try {
        await collect(a.sendMessage('find me some veg lunch'));
        expect(a.gateState.lastPreview).toBeDefined();
        active = selfConfirm;
        const t2 = await collect(a.sendMessage('yes'));
        const placed = results(t2, 'place_order')[0]!;
        expect(placed.isError).toBe(true);
        expect((placed.result as { code: string }).code).toBe('CONFIRMATION_GATE_BLOCKED');
        expect(t2.some((e) => e.type === 'meta' && e.kind === 'gate-blocked')).toBe(true);
      } finally {
        await a.close();
      }
    }, 60_000);

    it("re-previewing the SAME order after the user's yes still places it (no confirm loop)", async () => {
      const session = await getConnect()(veg);
      const shopper = createScriptedModel(shopperBrain({ city: veg.city }));
      const selfConfirm = createScriptedModel(shopperBrain({ city: veg.city, selfConfirm: true }));
      let active = shopper;
      const turnModel = createLlmTurnModel({
        specificationVersion: 'v4',
        provider: 'scripted',
        modelId: 'switch',
        supportedUrls: {},
        doGenerate: (o) => active.doGenerate(o),
        doStream: (o) => active.doStream(o),
      });
      const a = createGenieAgent({
        profile: veg,
        mcpSession: session,
        turnModel,
        maxToolSteps: 12,
      });
      try {
        await collect(a.sendMessage('find me some veg lunch'));
        active = selfConfirm;
        const t2 = await collect(a.sendMessage('yes'));
        const preview = results(t2, 'preview_order')[0]!;
        expect((preview.result as { note?: string }).note).toMatch(/already confirmed/);
        const placed = results(t2, 'place_order')[0]!;
        expect(placed.isError).toBe(false);
        expect((placed.result as { status: string }).status).toBe('PLACED');
      } finally {
        await a.close();
      }
    }, 60_000);
  });
}

// (a) in-process mock MCP server, clock pinned to 12:30 IST.
let mock: RunningMockServer;
beforeAll(async () => {
  mock = await startMockServer();
});
afterAll(async () => {
  await mock?.close();
});
defineLlmPathSuite('the mock MCP server', () => async (profile) => {
  const token = await mintTokenViaHttp(mock.url, profile);
  return connectToMcpServer({ url: mock.mcpUrl, bearerToken: token });
});

// (b) the real apps/server, when reachable.
const apiUrl = stripTrailingSlash(process.env.TWIGGY_API_URL ?? 'http://localhost:8787');
const realReachable = await isServerReachable(apiUrl);
describe.skipIf(!realReachable)('real server', () => {
  defineLlmPathSuite(
    `the real server at ${apiUrl}`,
    () => async (profile) => {
      const token = await mintEvalToken(apiUrl, profile);
      return connectToMcpServer({ url: `${apiUrl}/mcp`, bearerToken: token });
    },
    true,
  );
});
