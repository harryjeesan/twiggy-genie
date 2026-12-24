/**
 * Cancelling needs a confirmation in a later message, on both paths: the
 * gated `cancel_order` tool (LLM path) and the stub model.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectToMcpServer } from '../src/mcp-client';
import { cartEditedNote, createGenieAgent } from '../src/agent';
import { createLlmTurnModel } from '../src/llm-turn-model';
import { isCancelConfirmation } from '../src/policy/confirmation-gate';
import type { AgentEvent, AgentToolResultEvent } from '../src/events';
import type { UserProfile } from '../src/types';
import {
  startMockServer,
  mintTokenViaHttp,
  TEST_IST_TIME,
  type RunningMockServer,
} from './helpers/mock-server';
import { istClockAt, setMockClock } from '../src/mock-mcp/server';
import { createScriptedModel, shopperBrain, type Brain } from './helpers/scripted-llm';

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}
const text = (events: AgentEvent[]) =>
  events
    .filter((e): e is Extract<AgentEvent, { type: 'text-delta' }> => e.type === 'text-delta')
    .map((e) => e.text)
    .join('');
const results = (events: AgentEvent[], name: string) =>
  events.filter((e): e is AgentToolResultEvent => e.type === 'tool-result' && e.name === name);

const veg: UserProfile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 800 };

let mock: RunningMockServer;
beforeAll(async () => {
  mock = await startMockServer();
});
afterAll(async () => {
  await mock?.close();
});

describe('isCancelConfirmation', () => {
  it.each(['yes', 'yes cancel it', 'cancel it', 'haan', 'ok, cancel the order', 'cancel'])(
    'accepts %j',
    (t) => expect(isCancelConfirmation(t)).toBe(true),
  );
  it.each(["no don't cancel", 'wait', 'not yet', 'can I change it instead?', ''])(
    'rejects %j',
    (t) => expect(isCancelConfirmation(t)).toBe(false),
  );
});

/** Shops with shopperBrain; on "cancel"/"yes" after an order, (re)calls cancel_order like a model would. */
function shopThenCancelBrain(): Brain {
  const shop = shopperBrain({ city: veg.city });
  return (v) => {
    const placed = [...v.allResults]
      .reverse()
      .find((r) => r.toolName === 'place_order' && !r.isError);
    const wantsCancel = /\bcancel\b/i.test(v.userText) || (placed && /^yes\b/i.test(v.userText));
    if (!placed || !wantsCancel) return shop(v);
    const last = v.turnResults[v.turnResults.length - 1];
    if (!last)
      return { calls: [{ name: 'cancel_order', input: { order_id: placed.value.order_id } }] };
    if (last.isError && last.value.code === 'CANCEL_CONFIRMATION_REQUIRED')
      return { text: 'Cancel this order? Reply yes to confirm.' };
    return { text: last.isError ? `Could not cancel: ${String(last.value.code)}` : 'Cancelled.' };
  };
}

/**
 * Freezes the mock server's clock at the pinned test time and returns a function that moves it
 * to `simMinutes` (simulated) later. Frozen, so slow CI machines don't drift the order's status.
 */
function freezeMockClock(): (simMinutes: number) => void {
  const t0 = istClockAt(TEST_IST_TIME)();
  setMockClock(() => t0);
  return (simMinutes) => {
    const sim = Number(process.env.SIM_SPEED ?? '30');
    setMockClock(() => t0 + (simMinutes / sim) * 60_000);
  };
}

describe('cancel_order needs a confirmation', () => {
  it('LLM path: the first cancel_order only asks; a later yes cancels', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
      turnModel: createLlmTurnModel(createScriptedModel(shopThenCancelBrain())),
      maxToolSteps: 12,
    });
    try {
      await collect(agent.sendMessage('find me some veg lunch'));
      const placedTurn = await collect(agent.sendMessage('yes'));
      expect(results(placedTurn, 'place_order')[0]?.isError).toBe(false);

      const ask = await collect(agent.sendMessage('cancel my order'));
      const firstTry = results(ask, 'cancel_order')[0]!;
      expect(firstTry.isError).toBe(true);
      expect((firstTry.result as { code: string }).code).toBe('CANCEL_CONFIRMATION_REQUIRED');
      expect(text(ask)).toMatch(/Reply yes to confirm/);

      const confirm = await collect(agent.sendMessage('yes'));
      expect(results(confirm, 'cancel_order')[0]?.isError).toBe(false);
      expect(text(confirm)).toBe('Cancelled.');
    } finally {
      await agent.close();
    }
  }, 60_000);

  it('stub path: "cancel" asks first, "no" keeps the order, then "cancel" + "yes" cancels', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
    });
    try {
      await collect(agent.sendMessage('veg lunch under 400'));
      const placed = await collect(agent.sendMessage('yes'));
      expect(results(placed, 'place_order')[0]?.isError).toBe(false);

      const ask = await collect(agent.sendMessage('cancel my order'));
      expect(results(ask, 'cancel_order')).toHaveLength(0);
      expect(text(ask)).toMatch(/Reply yes to confirm/);

      const no = await collect(agent.sendMessage('no'));
      expect(results(no, 'cancel_order')).toHaveLength(0);

      await collect(agent.sendMessage('cancel it'));
      const yes = await collect(agent.sendMessage('yes'));
      expect(results(yes, 'cancel_order')[0]?.isError).toBe(false);
      expect(text(yes)).toBe('Your order has been cancelled.');
    } finally {
      await agent.close();
    }
  }, 60_000);

  it('warns about charges while PREPARING, and says "too late" once out for delivery', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
    });
    const advanceMockClock = freezeMockClock();
    try {
      await collect(agent.sendMessage('veg lunch under 400'));
      await collect(agent.sendMessage('yes'));

      advanceMockClock(2.5); // PREPARING
      const ask = await collect(agent.sendMessage('cancel my order'));
      expect(text(ask)).toMatch(
        /started cooking it, so you may be charged\. Reply yes to confirm\./,
      );
      await collect(agent.sendMessage('no'));

      advanceMockClock(10_000); // long delivered
      const late = await collect(agent.sendMessage('cancel my order'));
      expect(text(late)).toMatch(/already DELIVERED and can no longer be cancelled/);
      expect(agent.gateState.pendingCancel).toBeUndefined();
    } finally {
      setMockClock(istClockAt(TEST_IST_TIME));
      await agent.close();
    }
  }, 60_000);

  it('LLM path: the question carries the cooking warning while PREPARING; too late skips the question', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
      turnModel: createLlmTurnModel(createScriptedModel(shopThenCancelBrain())),
      maxToolSteps: 12,
    });
    const advanceMockClock = freezeMockClock();
    try {
      await collect(agent.sendMessage('find me some veg lunch'));
      await collect(agent.sendMessage('yes'));

      advanceMockClock(2.5);
      const ask = await collect(agent.sendMessage('cancel my order'));
      const asked = results(ask, 'cancel_order')[0]!.result as { code: string; hint: string };
      expect(asked.code).toBe('CANCEL_CONFIRMATION_REQUIRED');
      expect(asked.hint).toMatch(/may be charged/);

      advanceMockClock(10_000);
      const late = await collect(agent.sendMessage('cancel my order'));
      const refused = results(late, 'cancel_order')[0]!.result as { code: string };
      expect(refused.code).toBe('ORDER_NOT_CANCELLABLE');
    } finally {
      setMockClock(istClockAt(TEST_IST_TIME));
      await agent.close();
    }
  }, 60_000);

  it('Cancel button: agent.cancelOrder cancels at once, clears a pending question, and cancels once', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
    });
    try {
      await collect(agent.sendMessage('veg lunch under 400'));
      const placed = await collect(agent.sendMessage('yes'));
      const orderId = (results(placed, 'place_order')[0]?.result as { order_id: string }).order_id;

      await collect(agent.sendMessage('cancel my order'));
      expect(agent.gateState.pendingCancel?.orderId).toBe(orderId);

      const done = await agent.cancelOrder(orderId);
      expect(done.isError).toBe(false);
      expect(done.data.status).toBe('CANCELLED');
      expect(agent.gateState.pendingCancel).toBeUndefined();
      expect(agent.getHistory().slice(-2)).toEqual([
        {
          role: 'user',
          content: `(I cancelled order ${orderId.slice(0, 8)} with the Cancel button.)`,
        },
        { role: 'assistant', content: `Order ${orderId.slice(0, 8)} has been cancelled.` },
      ]);

      const again = await agent.cancelOrder(orderId);
      expect(again.isError).toBe(true);
      expect(again.data.code).toBe('ORDER_NOT_CANCELLABLE');
    } finally {
      await agent.close();
    }
  }, 60_000);

  it('cart buttons: noteCartEdited drops the preview, so a later "yes" places nothing', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token }),
    });
    try {
      await collect(agent.sendMessage('veg lunch under 400'));
      expect(agent.gateState.lastPreview).toBeDefined();

      await agent.noteCartEdited('removed Paneer Tikka');
      expect(agent.gateState.lastPreview).toBeUndefined();
      expect(agent.getHistory().slice(-2)).toEqual([
        {
          role: 'user',
          content: '(I changed my cart with the cart buttons: removed Paneer Tikka.)',
        },
        { role: 'assistant', content: cartEditedNote },
      ]);

      const after = await collect(agent.sendMessage('yes'));
      expect(results(after, 'place_order').filter((r) => !r.isError)).toHaveLength(0);
    } finally {
      await agent.close();
    }
  }, 60_000);
});

describe('recordExchange (LLM transcript)', () => {
  it('adds an outside exchange to a started transcript, and leaves an empty one to be seeded', () => {
    const tm = createLlmTurnModel(createScriptedModel(shopperBrain({ city: veg.city })));
    tm.recordExchange?.('(cancelled)', 'Order x has been cancelled.');
    expect(tm.getTranscript()).toHaveLength(0);

    tm.importState?.({ transcript: [{ role: 'user', content: 'hi' }] });
    tm.recordExchange?.('(cancelled)', 'Order x has been cancelled.');
    expect(tm.getTranscript().slice(-2)).toEqual([
      { role: 'user', content: '(cancelled)' },
      { role: 'assistant', content: 'Order x has been cancelled.' },
    ]);
  });
});

describe('remove_from_cart / clear_cart on the mock server', () => {
  it('removes some, then all, then clears', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const session = await connectToMcpServer({ url: mock.mcpUrl, bearerToken: token });
    try {
      const added = await session.callTool('add_to_cart', { dish_id: 'D0001', quantity: 3 });
      expect(added.isError).toBe(false);
      const less = await session.callTool('remove_from_cart', { dish_id: 'D0001', quantity: 1 });
      expect((less.data as { items: Array<{ quantity: number }> }).items[0]?.quantity).toBe(2);
      const missing = await session.callTool('remove_from_cart', { dish_id: 'D0003' });
      expect(missing.isError).toBe(true);
      const cleared = await session.callTool('clear_cart');
      expect((cleared.data as { items: unknown[] }).items).toEqual([]);
    } finally {
      await session.close();
    }
  }, 60_000);
});
