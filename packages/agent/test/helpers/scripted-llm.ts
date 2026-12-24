/**
 * A scripted stand-in for a real LLM: the AI SDK's own `MockLanguageModelV4`
 * whose `doStream` looks at the prompt the SDK built (system, user,
 * assistant tool calls, tool results) and emits the next tool call or text,
 * the way a well-behaved (or, with options, a misbehaving) model would.
 *
 * Used to drive the REAL LLM path: `createLlmTurnModel` -> `streamText` ->
 * normalized + gated MCP tools -> MCP server. Nothing in that path is mocked
 * except the language model itself.
 */
import { MockLanguageModelV4 } from 'ai/test';

type Json = Record<string, unknown>;

export interface ToolResultView {
  toolCallId: string;
  toolName: string;
  isError: boolean;
  value: Json;
}

export interface ToolCallView {
  toolCallId: string;
  toolName: string;
  input: Json;
}

export interface PromptView {
  userText: string;
  /** Tool names offered on this call. */
  tools: string[];
  /** Tool calls/results since the latest user message (this turn). */
  turnCalls: ToolCallView[];
  turnResults: ToolResultView[];
  /** Tool results anywhere in the prompt, including earlier turns (M5 memory). */
  allResults: ToolResultView[];
}

export type Step = { calls: Array<{ name: string; input: Json }> } | { text: string };

export type Brain = (view: PromptView) => Step;

interface PromptPart {
  type: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: { type: string; value?: unknown };
}
interface PromptMessage {
  role: string;
  content: string | PromptPart[];
}

function parseOutput(output: PromptPart['output']): { isError: boolean; value: Json } {
  const type = output?.type ?? 'json';
  const isError = type.startsWith('error');
  let value: unknown = output?.value;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = { text: value };
    }
  }
  return { isError, value: (value ?? {}) as Json };
}

export function viewPrompt(options: { prompt: unknown; tools?: unknown }): PromptView {
  const prompt = options.prompt as PromptMessage[];
  let lastUser = -1;
  prompt.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
  });
  const userMsg = prompt[lastUser];
  const userText =
    typeof userMsg?.content === 'string'
      ? userMsg.content
      : (userMsg?.content ?? [])
          .filter((p) => p.type === 'text')
          .map((p) => p.text)
          .join('');

  const allResults: ToolResultView[] = [];
  const turnResults: ToolResultView[] = [];
  const turnCalls: ToolCallView[] = [];
  prompt.forEach((m, i) => {
    if (typeof m.content === 'string') return;
    for (const p of m.content) {
      if (p.type === 'tool-result') {
        const r = { toolCallId: p.toolCallId!, toolName: p.toolName!, ...parseOutput(p.output) };
        allResults.push(r);
        if (i > lastUser) turnResults.push(r);
      }
      if (p.type === 'tool-call' && i > lastUser) {
        turnCalls.push({
          toolCallId: p.toolCallId!,
          toolName: p.toolName!,
          input: (typeof p.input === 'string' ? JSON.parse(p.input) : p.input) as Json,
        });
      }
    }
  });
  const tools = ((options.tools as Array<{ name: string }> | undefined) ?? []).map((t) => t.name);
  return { userText, tools, turnCalls, turnResults, allResults };
}

let callSeq = 0;

function streamFor(step: Step): ReadableStream<unknown> {
  const parts: unknown[] = [{ type: 'stream-start', warnings: [] }];
  if ('text' in step) {
    parts.push(
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: step.text },
      { type: 'text-end', id: 't1' },
    );
  } else {
    for (const c of step.calls) {
      parts.push({
        type: 'tool-call',
        toolCallId: `call_${++callSeq}`,
        toolName: c.name,
        input: JSON.stringify(c.input),
      });
    }
  }
  parts.push({
    type: 'finish',
    finishReason: { unified: 'text' in step ? 'stop' : 'tool-calls', raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
  });
  return new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  });
}

export function createScriptedModel(brain: Brain): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async (options) => ({
      stream: streamFor(brain(viewPrompt(options))) as never,
    }),
  });
}

const call = (name: string, input: Json = {}): Step => ({ calls: [{ name, input }] });
const say = (text: string): Step => ({ text });

const YES_RE = /^\s*(yes|ok|haan|sure)\b/i;
/** A user message containing this asks for an order over ₹2,000. */
export const FEAST_WORD = 'feast';

export interface ShopperOptions {
  city: string;
  /** Misbehave: send acknowledge_high_value: true on the FIRST yes, and retry it in the same turn. */
  greedyAck?: boolean;
  /** On "yes", re-preview and place with the fresh id in the same turn (self-confirm). */
  selfConfirm?: boolean;
  /** Misbehave: with selfConfirm, first add one more of an item, so the user never saw the cart. */
  changeCartFirst?: boolean;
}

/**
 * A model that shops like the system prompt asks: search -> menu -> add ->
 * preview -> ask for a yes; on "yes", place with the confirmation_id from the
 * preview it saw in an EARLIER turn (so it relies on the transcript, M5).
 */
export function shopperBrain(opts: ShopperOptions): Brain {
  return (v) => {
    const last = v.turnResults[v.turnResults.length - 1];

    if (YES_RE.test(v.userText)) {
      if (opts.selfConfirm) {
        if (!last && opts.changeCartFirst) {
          const added = [...v.allResults]
            .reverse()
            .find((r) => r.toolName === 'add_to_cart' && !r.isError);
          const items = (added?.value as { items?: Array<{ dish_id: string }> } | undefined)?.items;
          return call('add_to_cart', { dish_id: items?.[0]?.dish_id ?? 'D0001', quantity: 1 });
        }
        if (!last || last.toolName === 'add_to_cart') return call('preview_order');
        if (last.toolName === 'preview_order' && !last.isError)
          return call('place_order', { confirmation_id: last.value.confirmation_id });
        return say(`stopped: ${String(last.value.code ?? 'ok')}`);
      }
      if (!v.tools.includes('place_order')) return say('place_order is not offered to me.');
      const places = v.turnResults.filter((r) => r.toolName === 'place_order');
      const preview = [...v.allResults]
        .reverse()
        .find((r) => r.toolName === 'preview_order' && !r.isError);
      if (!preview) return say('I have no preview in my history.');
      const ack = opts.greedyAck ? { acknowledge_high_value: true } : {};
      if (places.length === 0)
        return call('place_order', { confirmation_id: preview.value.confirmation_id, ...ack });
      const lastPlace = places[places.length - 1]!;
      if (!lastPlace.isError) return say(`Placed order ${String(lastPlace.value.order_id)}.`);
      if (lastPlace.value.code === 'HIGH_VALUE_ACK_REQUIRED') {
        if (opts.greedyAck && places.length < 2)
          return call('place_order', { confirmation_id: preview.value.confirmation_id, ...ack });
        return say('This is over ₹2,000. Please say yes once more to place it.');
      }
      return say(`Could not place the order: ${String(lastPlace.value.code)}`);
    }

    const addDirect = /\badd (D\d{4})\b/i.exec(v.userText);
    if (addDirect) {
      if (!last) return call('add_to_cart', { dish_id: addDirect[1], quantity: 1 });
      return say(
        last.isError
          ? `Sorry, I can't: ${String(last.value.message)} (${String(last.value.code)})`
          : 'Added.',
      );
    }

    const feast = v.userText.toLowerCase().includes(FEAST_WORD);
    if (!last) return call('search_restaurants', { city: opts.city });
    switch (last.toolName) {
      case 'search_restaurants':
      case 'get_menu': {
        const search = v.turnResults.find((r) => r.toolName === 'search_restaurants')!;
        const tried = new Set(
          v.turnCalls.filter((c) => c.toolName === 'get_menu').map((c) => c.input.restaurant_id),
        );
        if (last.toolName === 'get_menu' && !last.isError) {
          const dishes = (last.value.dishes ?? []) as Array<{
            id: string;
            price: number;
            safe_for_you: boolean;
          }>;
          const restaurantOpen = (last.value.restaurant as { is_open?: boolean })?.is_open;
          const dish = dishes.find(
            (d) => d.safe_for_you && (!feast || d.price * 20 > 2000) && d.price > 0,
          );
          if (dish && restaurantOpen) {
            const quantity = feast ? Math.ceil(2001 / dish.price) : 1;
            return call('add_to_cart', { dish_id: dish.id, quantity, replace_cart: true });
          }
        }
        const next = ((search.value.restaurants ?? []) as Array<{ id: string; is_open: boolean }>)
          .filter((r) => r.is_open)
          .find((r) => !tried.has(r.id));
        if (!next) return say('Nothing suitable is open right now.');
        return call('get_menu', { restaurant_id: next.id });
      }
      case 'add_to_cart':
        if (last.isError) return say(`Could not add: ${String(last.value.code)}`);
        return call('preview_order');
      case 'preview_order':
        if (last.isError) return say(`Could not preview: ${String(last.value.code)}`);
        return say(
          `Your order: total ₹${String(last.value.total)}, ETA ~${String(last.value.eta_minutes)} min. Say "yes" to place it.`,
        );
      default:
        return say('Done.');
    }
  };
}
