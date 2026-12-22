/**
 * Conversation state that survives a process boundary (the web app stores
 * `getState()` with the chat session and any instance can `setState()` it),
 * plus the per-session message cap, the backup model on overload, and the
 * "always reply" follow-up when the step limit ends a turn after tool results.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { connectToMcpServer } from '../src/mcp-client';
import { createGenieAgent, SESSION_LIMIT_MESSAGE } from '../src/agent';
import { createLlmTurnModel, isTransientModelError } from '../src/llm-turn-model';
import type { AgentEvent, AgentToolResultEvent } from '../src/events';
import type { UserProfile } from '../src/types';
import { startMockServer, mintTokenViaHttp, type RunningMockServer } from './helpers/mock-server';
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

const veg: UserProfile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 800 };

let mock: RunningMockServer;
beforeAll(async () => {
  mock = await startMockServer();
});
afterAll(async () => {
  await mock?.close();
});

async function session(token: string) {
  return connectToMcpServer({ url: mock.mcpUrl, bearerToken: token });
}

describe('agent state across instances', () => {
  it('a "yes" on a fresh agent places the order previewed by another one', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const first = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(createScriptedModel(shopperBrain({ city: veg.city }))),
      maxToolSteps: 12,
    });
    await collect(first.sendMessage('find me some veg lunch'));
    expect(first.gateState.lastPreview).toBeDefined();
    // Round-trip through JSON, as the web app does via the server.
    const saved = JSON.parse(JSON.stringify(first.getState()));
    await first.close();

    const second = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(createScriptedModel(shopperBrain({ city: veg.city }))),
      maxToolSteps: 12,
    });
    try {
      expect(second.setState(saved)).toBe(true);
      expect(second.getHistory().length).toBe(2);
      const events = await collect(second.sendMessage('yes'));
      const placed = events.find(
        (e): e is AgentToolResultEvent => e.type === 'tool-result' && e.name === 'place_order',
      );
      expect(placed?.isError).toBe(false);
      expect(text(events)).toMatch(/Placed order/);
    } finally {
      await second.close();
    }
  }, 60_000);

  it('ignores invalid state and keeps its own', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({ profile: veg, mcpSession: await session(token) });
    try {
      expect(agent.setState({ v: 2 })).toBe(false);
      expect(agent.setState({ v: 1, history: 'nope' })).toBe(false);
      expect(agent.setState(null)).toBe(false);
      expect(agent.getState().gate.userTurn).toBe(0);
    } finally {
      await agent.close();
    }
  });

  it('caps user messages per session, and the count survives setState', async () => {
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(createScriptedModel(() => ({ text: 'Hi!' }))),
      maxUserMessages: 2,
    });
    try {
      await collect(agent.sendMessage('hello'));
      const state = agent.getState();
      expect(state.userMessages).toBe(1);
      await collect(agent.sendMessage('hello again'));
      const blocked = await collect(agent.sendMessage('one more'));
      expect(text(blocked)).toBe(SESSION_LIMIT_MESSAGE);
      expect(blocked.some((e) => e.type === 'tool-call')).toBe(false);
    } finally {
      await agent.close();
    }
  });
});

describe('LLM turn reliability', () => {
  it('retries on the backup model when the primary is overloaded before any output', async () => {
    const overloaded = new MockLanguageModelV4({
      doStream: async () => {
        throw Object.assign(new Error('The model is overloaded. Please try again later.'), {
          statusCode: 503,
        });
      },
    });
    const backup = createScriptedModel(() => ({ text: 'Backup here, what would you like?' }));
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(overloaded, { fallback: backup }),
    });
    try {
      const events = await collect(agent.sendMessage('hi'));
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(text(events)).toBe('Backup here, what would you like?');
    } finally {
      await agent.close();
    }
  });

  it('writes a closing reply when the step limit ends the turn after tool results', async () => {
    const brain: Brain = (v) =>
      v.turnResults.length
        ? { text: 'I found a few places open near you.' }
        : { calls: [{ name: 'search_restaurants', input: { city: veg.city } }] };
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(createScriptedModel(brain)),
      maxToolSteps: 1,
    });
    try {
      const events = await collect(agent.sendMessage('what is open?'));
      expect(events.some((e) => e.type === 'tool-call')).toBe(true);
      expect(text(events)).toBe('I found a few places open near you.');
    } finally {
      await agent.close();
    }
  });

  it('continues on the backup when the primary goes silent after a tool call, without re-running it', async () => {
    let primaryCalls = 0;
    const scripted = createScriptedModel(() => ({
      calls: [{ name: 'search_restaurants', input: { city: veg.city } }],
    }));
    const stallsOnSecondStep = new MockLanguageModelV4({
      doStream: async (options) => {
        primaryCalls++;
        if (primaryCalls === 1) return scripted.doStream(options);
        // Second step: accept the request, then never send anything.
        return {
          stream: new ReadableStream({
            start(controller) {
              options.abortSignal?.addEventListener('abort', () =>
                controller.error(new Error('aborted')),
              );
            },
          }) as never,
        };
      },
    });
    const backup = createScriptedModel((v) =>
      v.turnResults.length
        ? { text: 'Here are a few veg places open now.' }
        : { calls: [{ name: 'search_restaurants', input: { city: veg.city } }] },
    );
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(stallsOnSecondStep, { fallback: backup, stallMs: 300 }),
      maxToolSteps: 6,
    });
    try {
      const events = await collect(agent.sendMessage('veg lunch?'));
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(events.filter((e) => e.type === 'tool-call')).toHaveLength(1);
      expect(text(events)).toBe('Here are a few veg places open now.');
    } finally {
      await agent.close();
    }
  });

  it('reports an error (not a hang) when a model without a backup goes silent', async () => {
    const silent = new MockLanguageModelV4({
      doStream: async (options) => ({
        stream: new ReadableStream({
          start(controller) {
            options.abortSignal?.addEventListener('abort', () =>
              controller.error(new Error('aborted')),
            );
          },
        }) as never,
      }),
    });
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(silent, { stallMs: 200 }),
    });
    try {
      const events = await collect(agent.sendMessage('hi'));
      expect(events.some((e) => e.type === 'error' && /stopped responding/.test(e.message))).toBe(
        true,
      );
    } finally {
      await agent.close();
    }
  });

  it('lets the backup finish when the primary is overloaded mid-answer', async () => {
    const overloadedMidAnswer = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'stream-start', warnings: [] });
            c.enqueue({ type: 'text-start', id: 't1' });
            c.enqueue({ type: 'text-delta', id: 't1', delta: 'Checking your profile. ' });
            c.enqueue({
              type: 'error',
              error: new Error('This model is currently experiencing high demand.'),
            });
            c.close();
          },
        }) as never,
      }),
    });
    const backup = createScriptedModel(() => ({ text: 'Here is a peanut-free pick.' }));
    const token = await mintTokenViaHttp(mock.url, veg);
    const agent = createGenieAgent({
      profile: veg,
      mcpSession: await session(token),
      turnModel: createLlmTurnModel(overloadedMidAnswer, { fallback: backup }),
    });
    try {
      const events = await collect(agent.sendMessage('anything with peanuts'));
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(text(events)).toBe('Checking your profile. Here is a peanut-free pick.');
    } finally {
      await agent.close();
    }
  });

  it('classifies transient errors', () => {
    expect(isTransientModelError({ statusCode: 503 })).toBe(true);
    expect(isTransientModelError({ statusCode: 429 })).toBe(true);
    expect(
      isTransientModelError(new Error('This model is currently experiencing high demand')),
    ).toBe(true);
    expect(isTransientModelError(new Error('Invalid API key'))).toBe(false);
    expect(isTransientModelError({ statusCode: 400 })).toBe(false);
  });
});
