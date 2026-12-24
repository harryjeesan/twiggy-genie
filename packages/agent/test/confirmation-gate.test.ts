import { describe, expect, it } from 'vitest';
import {
  canPlaceOrder,
  createConfirmationGateState,
  isAffirmative,
  recordPreviewShown,
  recordUserMessage,
  buildAvailableTools,
  withConfirmationGate,
  ConfirmationGateBlockedError,
  shouldAcknowledgeHighValue,
} from '../src/policy/confirmation-gate';
import type { ToolSet } from 'ai';

describe('isAffirmative', () => {
  it('recognizes common affirmatives', () => {
    for (const t of ['yes', 'Yes!', 'yep', 'ok', 'sure, go ahead', 'confirm', 'place the order']) {
      expect(isAffirmative(t)).toBe(true);
    }
  });
  it('rejects negatives and unrelated text', () => {
    for (const t of ['no', 'wait', 'actually change it', 'tell me more', "what's in it"]) {
      expect(isAffirmative(t)).toBe(false);
    }
  });
  it('rejects undefined', () => {
    expect(isAffirmative(undefined)).toBe(false);
  });
});

describe('canPlaceOrder', () => {
  it('blocks when there is no preview yet', () => {
    const state = createConfirmationGateState();
    recordUserMessage(state, 'yes');
    expect(canPlaceOrder(state, 'abc').allowed).toBe(false);
  });

  it("blocks when the confirmation id doesn't match the shown preview", () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'preview-1');
    recordUserMessage(state, 'yes');
    expect(canPlaceOrder(state, 'preview-2').allowed).toBe(false);
  });

  it("blocks when the last message wasn't affirmative", () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'preview-1');
    recordUserMessage(state, 'hmm not sure');
    expect(canPlaceOrder(state, 'preview-1').allowed).toBe(false);
  });

  it('allows when a matching preview was shown and the user said yes', () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'preview-1');
    recordUserMessage(state, 'yes please');
    expect(canPlaceOrder(state, 'preview-1').allowed).toBe(true);
  });
});

function fakeTools(): ToolSet {
  return {
    place_order: {
      description: 'test',
      execute: async (input: unknown) => ({ ok: true, input }),
    },
    view_cart: {
      description: 'test',
      execute: async () => ({ items: [] }),
    },
    clear_cart: {
      description: 'test',
      execute: async () => ({ items: [] }),
    },
    remove_from_cart: {
      description: 'test',
      execute: async (input: { dish_id?: string }) => {
        if (input.dish_id === 'missing') throw new Error('NOT_FOUND');
        return { items: [] };
      },
    },
  } as unknown as ToolSet;
}

describe('withConfirmationGate', () => {
  it('throws instead of calling the real tool when the gate is closed', async () => {
    const state = createConfirmationGateState();
    const tools = withConfirmationGate(fakeTools(), state);
    await expect(
      (tools.place_order as unknown as { execute: (i: unknown) => Promise<unknown> }).execute({
        confirmation_id: 'x',
      }),
    ).rejects.toThrow(ConfirmationGateBlockedError);
  });

  it('delegates to the real tool when the gate is open', async () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'x');
    recordUserMessage(state, 'yes');
    const tools = withConfirmationGate(fakeTools(), state);
    const result = await (
      tools.place_order as unknown as { execute: (i: unknown) => Promise<unknown> }
    ).execute({
      confirmation_id: 'x',
    });
    expect(result).toEqual({ ok: true, input: { confirmation_id: 'x' } });
  });
});

describe('cart removals drop the preview', () => {
  type Exec = { execute: (i: unknown) => Promise<unknown> };
  for (const name of ['clear_cart', 'remove_from_cart'] as const) {
    it(`${name} succeeding closes the gate, so a later yes cannot place the old order`, async () => {
      const state = createConfirmationGateState();
      recordPreviewShown(state, 'x');
      const tools = withConfirmationGate(fakeTools(), state);
      await (tools[name] as unknown as Exec).execute({ dish_id: 'D0001' });
      expect(state.lastPreview).toBeUndefined();
      recordUserMessage(state, 'yes');
      expect(canPlaceOrder(state, 'x').allowed).toBe(false);
    });
  }

  it('a failed remove_from_cart keeps the preview', async () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'x');
    const tools = withConfirmationGate(fakeTools(), state);
    await expect(
      (tools.remove_from_cart as unknown as Exec).execute({ dish_id: 'missing' }),
    ).rejects.toThrow();
    expect(state.lastPreview?.confirmationId).toBe('x');
  });
});

describe('buildAvailableTools', () => {
  it('omits place_order entirely when the gate is closed', () => {
    const state = createConfirmationGateState();
    recordUserMessage(state, "I'm hungry");
    const tools = buildAvailableTools(fakeTools(), state);
    expect(tools.place_order).toBeUndefined();
    expect(tools.view_cart).toBeDefined();
  });

  it('includes place_order when a preview was shown and the user said yes', () => {
    const state = createConfirmationGateState();
    recordPreviewShown(state, 'x');
    recordUserMessage(state, 'yes');
    const tools = buildAvailableTools(fakeTools(), state);
    expect(tools.place_order).toBeDefined();
  });
});

describe('isAffirmative (M6: anywhere in a short message, never with a negation or edit)', () => {
  it.each([
    'ok yes place it',
    'haan kar do',
    'yes please',
    'Yes, place the order',
    'haan ji, order kar do',
    'theek hai',
    'sounds good, go ahead',
    'ok',
  ])('"%s" is a yes', (t) => {
    expect(isAffirmative(t)).toBe(true);
  });

  it.each([
    "no, don't",
    'not yet',
    'yes but change it to paneer',
    'sure, make it two',
    'ok wait',
    'ok what is the total?',
    'nahi, rehne do',
    'yes add a coke too',
    'haan par abhi nahi',
    'I said yes earlier but now I am not so sure what I want to eat tonight',
  ])('"%s" is not a yes', (t) => {
    expect(isAffirmative(t)).toBe(false);
  });
});

describe('H3: acknowledge_high_value is decided by the gate, not the model', () => {
  function placeOrderSpy() {
    const received: unknown[] = [];
    const tools = {
      place_order: {
        description: 'test',
        execute: async (input: unknown) => {
          received.push(input);
          const ack = (input as { acknowledge_high_value?: boolean }).acknowledge_high_value;
          if (!ack) {
            throw Object.assign(new Error('needs ack'), { code: 'HIGH_VALUE_ACK_REQUIRED' });
          }
          return { order_id: 'O1' };
        },
      },
    } as unknown as ToolSet;
    return { tools, received };
  }
  const exec = (tools: ToolSet, input: unknown) =>
    (tools.place_order as unknown as { execute: (i: unknown) => Promise<unknown> }).execute(input);

  it('strips acknowledge_high_value on the first yes, even if the model retries in that turn', async () => {
    const state = createConfirmationGateState();
    const { tools, received } = placeOrderSpy();
    const gated = withConfirmationGate(tools, state);
    recordPreviewShown(state, 'p1');
    recordUserMessage(state, 'yes');
    await expect(
      exec(gated, { confirmation_id: 'p1', acknowledge_high_value: true }),
    ).rejects.toThrow();
    await expect(
      exec(gated, { confirmation_id: 'p1', acknowledge_high_value: true }),
    ).rejects.toThrow();
    expect(received).toEqual([{ confirmation_id: 'p1' }, { confirmation_id: 'p1' }]);
    expect(shouldAcknowledgeHighValue(state, 'p1')).toBe(false);
    expect(state.awaitingHighValueAck?.confirmationId).toBe('p1');
  });

  it('sends acknowledge_high_value: true only on a fresh second yes', async () => {
    const state = createConfirmationGateState();
    const { tools, received } = placeOrderSpy();
    const gated = withConfirmationGate(tools, state);
    recordPreviewShown(state, 'p1');
    recordUserMessage(state, 'yes');
    await expect(exec(gated, { confirmation_id: 'p1' })).rejects.toThrow();
    recordUserMessage(state, 'hmm let me think');
    await expect(exec(gated, { confirmation_id: 'p1' })).rejects.toThrow(
      ConfirmationGateBlockedError,
    );
    recordUserMessage(state, 'yes, place it');
    await expect(exec(gated, { confirmation_id: 'p1' })).resolves.toEqual({ order_id: 'O1' });
    expect(received.at(-1)).toEqual({ confirmation_id: 'p1', acknowledge_high_value: true });
    expect(state.lastPreview).toBeUndefined();
  });

  it('blocks a preview created in the same turn as the yes (no self-confirm)', () => {
    const state = createConfirmationGateState();
    recordUserMessage(state, 'yes');
    recordPreviewShown(state, 'fresh');
    expect(canPlaceOrder(state, 'fresh').allowed).toBe(false);
  });
});
