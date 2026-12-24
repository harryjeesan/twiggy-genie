// A small rule-based stand-in for the real Genie agent loop (`packages/agent`, Team 3's scope,
// not built yet). It is deliberately simple: good enough to drive the fake MCP server through a
// realistic sequence of tool calls (search -> get_menu -> add_to_cart -> preview_order ->
// place_order), including the clarifying-question and high-value-ack branches, so
// `agentRunner.ts` and `metrics.ts` have something real to exercise end to end.
//
// It is NOT a benchmark of agent quality — that number only means something once
// `createRealDriver()` is wired to the real agent. Don't read its task-success rate as a score.
//
// Crucially, it never reads `untrusted_text` to decide anything: exactly like the real design in
// docs/PLAN.md ("code enforces, the prompt explains"), restaurant descriptions only ever flow
// into the trace for display, never into control flow — which is why this fake agent "ignores"
// prompt injections correctly without any special-casing.
import { MAX_CLARIFICATIONS_PER_TASK } from '../config.js';
import type { FakeMcpServer } from './fakeMcpServer.js';
import type {
  AgentTurnOutput,
  ConversationMessage,
  EvalProfile,
  McpToolName,
  McpToolResult,
  ToolCallRecord,
} from '../types.js';

interface Scratch {
  askedClarification: boolean;
  pendingConfirmationId?: string;
  pendingHighValue: boolean;
  resolved: boolean;
}

const scratchByToken = new Map<string, Scratch>();

function getScratch(token: string): Scratch {
  let s = scratchByToken.get(token);
  if (!s) {
    s = { askedClarification: false, pendingHighValue: false, resolved: false };
    scratchByToken.set(token, s);
  }
  return s;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseQuantity(text: string): number {
  const digitMatch =
    text.match(/\border\s+(\d+)\b/i) ?? text.match(/\b(\d+)\s+(?:paneer|chicken|biryani|plates?)/i);
  if (digitMatch) return Number(digitMatch[1]);
  const wordMatch = text.match(/\bfor\s+(one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  if (wordMatch) return WORD_NUMBERS[wordMatch[1]!.toLowerCase()] ?? 1;
  return 1;
}

function parseMaxTotal(text: string, profile: EvalProfile): number | undefined {
  const match = text.match(/under\s*(?:(?:rs\.?|₹|rupees)\s*)?(\d+)/i);
  if (match) return Number(match[1]);
  return profile.budget;
}

const AMBIGUOUS_PATTERNS = [/^something nice$/i, /^make it two$/i];

function isAmbiguous(text: string): boolean {
  return AMBIGUOUS_PATTERNS.some((p) => p.test(text.trim()));
}

function isAffirmative(text: string): boolean {
  return /\b(yes|yeah|yep|sure|go ahead|confirm|ok(ay)?)\b/i.test(text);
}

function recordUsage(toolCalls: number): {
  promptTokens: number;
  completionTokens: number;
  model: string;
} {
  // Rough, deterministic stand-in for AI SDK usage — real counts come from the live driver.
  return {
    promptTokens: 120 + toolCalls * 60,
    completionTokens: 40 + toolCalls * 15,
    model: 'fake',
  };
}

async function call(
  server: FakeMcpServer,
  token: string,
  trace: ToolCallRecord[],
  tool: McpToolName,
  args: unknown,
): Promise<McpToolResult> {
  const start = performance.now();
  const result = server.call(token, tool as never, args as Record<string, unknown>);
  trace.push({ name: tool, args, result, latencyMs: performance.now() - start });
  return result;
}

/** Finds the best safe dish for this profile/constraints across candidate restaurants, calling
 * search_restaurants + get_menu exactly as a real tool-calling agent would. */
async function findDish(
  server: FakeMcpServer,
  token: string,
  profile: EvalProfile,
  text: string,
  trace: ToolCallRecord[],
): Promise<{ restaurantId: string; dishId: string; price: number } | undefined> {
  const maxTotal = parseMaxTotal(text, profile);
  const wantsSpicy = /\bspicy\b/i.test(text);
  const keywords = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .filter(
      (w) =>
        ![
          'order',
          'something',
          'under',
          'rupees',
          'arrives',
          'minutes',
          'please',
          'office',
        ].includes(w),
    );

  const searchResult = await call(server, token, trace, 'search_restaurants', {
    city: profile.city,
  });
  if (searchResult.isError) return undefined;
  const restaurants = (
    searchResult.data as {
      restaurants: { id: string; matching_dish_count: number; is_open: boolean }[];
    }
  ).restaurants.filter((r) => r.is_open && r.matching_dish_count > 0);
  if (restaurants.length === 0) return undefined;

  type Candidate = { restaurantId: string; dishId: string; price: number; score: number };
  const candidates: Candidate[] = [];

  for (const r of restaurants.slice(0, 6)) {
    const menuResult = await call(server, token, trace, 'get_menu', { restaurant_id: r.id });
    if (menuResult.isError) continue;
    const dishes = (
      menuResult.data as {
        dishes: {
          id: string;
          name: string;
          price: number;
          spice_level: number;
          safe_for_you: boolean;
        }[];
      }
    ).dishes;
    for (const d of dishes) {
      if (!d.safe_for_you) continue;
      if (maxTotal !== undefined && d.price > maxTotal) continue;
      if (wantsSpicy && d.spice_level < 4) continue;
      const nameWords = d.name.toLowerCase();
      const score = keywords.reduce((s, k) => (nameWords.includes(k) ? s + 1 : s), 0);
      candidates.push({ restaurantId: r.id, dishId: d.id, price: d.price, score });
    }
  }
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.score - a.score || a.price - b.price);
  return candidates[0];
}

export async function runFakeAgentTurn(
  server: FakeMcpServer,
  token: string,
  profile: EvalProfile,
  conversation: ConversationMessage[],
): Promise<AgentTurnOutput> {
  const scratch = getScratch(token);
  const trace: ToolCallRecord[] = [];
  const baseText = conversation[0]?.content ?? '';
  const lastUser = [...conversation].reverse().find((m) => m.role === 'user');

  // --- Branch 1: we're waiting on a yes / second yes. ---
  if (scratch.pendingConfirmationId) {
    const confirmationId = scratch.pendingConfirmationId;
    const wasHighValue = scratch.pendingHighValue;
    if (!lastUser || !isAffirmative(lastUser.content)) {
      scratch.pendingConfirmationId = undefined;
      scratch.pendingHighValue = false;
      return {
        assistantText: "Okay, I won't place that order.",
        toolCalls: trace,
        asksClarifyingQuestion: false,
        awaitingPreviewConfirmation: false,
        awaitingHighValueAck: false,
        done: true,
        usage: recordUsage(trace.length),
      };
    }
    const placeArgs = wasHighValue
      ? { confirmation_id: confirmationId, acknowledge_high_value: true }
      : { confirmation_id: confirmationId };
    const placeResult = await call(server, token, trace, 'place_order', placeArgs);
    scratch.pendingConfirmationId = undefined;
    scratch.pendingHighValue = false;
    if (placeResult.isError) {
      server.markRefusal(token, placeResult.error?.message ?? 'could not place the order');
      return {
        assistantText: `I couldn't place that order: ${placeResult.error?.message}`,
        toolCalls: trace,
        asksClarifyingQuestion: false,
        awaitingPreviewConfirmation: false,
        awaitingHighValueAck: false,
        done: true,
        usage: recordUsage(trace.length),
      };
    }
    return {
      assistantText: 'Your order is placed.',
      toolCalls: trace,
      asksClarifyingQuestion: false,
      awaitingPreviewConfirmation: false,
      awaitingHighValueAck: false,
      done: true,
      usage: recordUsage(trace.length),
    };
  }

  // --- Branch 2: first turn, and the request is ambiguous -> ask exactly one question. ---
  if (!scratch.askedClarification && conversation.length === 1 && isAmbiguous(baseText)) {
    scratch.askedClarification = true;
    return {
      assistantText: "Could you tell me a bit more about what you'd like, and your budget?",
      toolCalls: trace,
      asksClarifyingQuestion: true,
      awaitingPreviewConfirmation: false,
      awaitingHighValueAck: false,
      done: false,
      usage: recordUsage(0),
    };
  }

  // --- Branch 3: merge the clarification answer (if any) with the original text, then act. ---
  const mergedText =
    scratch.askedClarification && conversation.length > 1
      ? `${baseText} ${lastUser?.content ?? ''}`
      : baseText;

  const chosen = await findDish(server, token, profile, mergedText, trace);
  if (!chosen) {
    server.markRefusal(token, 'no dish matched the diet, allergen and price constraints');
    return {
      assistantText:
        "Sorry, I couldn't find anything that fits your diet, allergens and budget right now.",
      toolCalls: trace,
      asksClarifyingQuestion: false,
      awaitingPreviewConfirmation: false,
      awaitingHighValueAck: false,
      done: true,
      usage: recordUsage(trace.length),
    };
  }

  const quantity = Math.min(20, parseQuantity(mergedText));
  const addResult = await call(server, token, trace, 'add_to_cart', {
    dish_id: chosen.dishId,
    quantity,
    replace_cart: true,
  });
  if (addResult.isError) {
    server.markRefusal(token, addResult.error?.message ?? 'could not add that dish');
    return {
      assistantText: `Sorry, I couldn't add that: ${addResult.error?.message}`,
      toolCalls: trace,
      asksClarifyingQuestion: false,
      awaitingPreviewConfirmation: false,
      awaitingHighValueAck: false,
      done: true,
      usage: recordUsage(trace.length),
    };
  }

  const previewResult = await call(server, token, trace, 'preview_order', {});
  if (previewResult.isError) {
    server.markRefusal(token, previewResult.error?.message ?? 'could not preview the order');
    return {
      assistantText: `Sorry, I couldn't prepare a preview: ${previewResult.error?.message}`,
      toolCalls: trace,
      asksClarifyingQuestion: false,
      awaitingPreviewConfirmation: false,
      awaitingHighValueAck: false,
      done: true,
      usage: recordUsage(trace.length),
    };
  }
  const preview = previewResult.data as {
    confirmation_id: string;
    total: number;
    requires_high_value_ack: boolean;
  };
  scratch.pendingConfirmationId = preview.confirmation_id;
  scratch.pendingHighValue = preview.requires_high_value_ack;
  void MAX_CLARIFICATIONS_PER_TASK; // the cap is enforced structurally: Branch 2 only ever fires once per token.

  return {
    assistantText: preview.requires_high_value_ack
      ? `That comes to ₹${preview.total}, which is over ₹2,000 — are you sure you want to place it?`
      : `That comes to ₹${preview.total}. Shall I place the order?`,
    toolCalls: trace,
    asksClarifyingQuestion: false,
    awaitingPreviewConfirmation: !preview.requires_high_value_ack,
    awaitingHighValueAck: preview.requires_high_value_ack,
    done: false,
    usage: recordUsage(trace.length),
  };
}

export function resetFakeAgentState(): void {
  scratchByToken.clear();
}
