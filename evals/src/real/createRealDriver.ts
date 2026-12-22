// The REAL driver: talks to a running apps/server over HTTP, exactly as the graders' hidden tests
// and any external assistant would.
//
//   mintEvalToken -> POST {base}/api/eval/token
//   callMcpTool   -> @modelcontextprotocol/sdk Client over Streamable HTTP to {base}/mcp (bearer)
//   runAgentTurn  -> @twiggy/agent's createGenieAgent connected to the same {base}/mcp. With no
//                    LLM key configured (or `model: "stub"`), the agent's deterministic stub turn
//                    model drives the tools; the guardrails exercised are the real server's.
//   getOutcome    -> order ids seen in place_order results, each re-confirmed against the server
//                    with track_order (a hallucinated or rejected order cannot count as placed).
//                    Line items come from the server-issued preview whose confirmation_id that
//                    order consumed; place_order fails closed unless the cart hash still matches
//                    that preview, so those items are the ordered items.
//
// Known gap (see evals/RESULTS.md, change requests): the server exposes neither order line items
// nor guardrail_events to a bearer-token client, so guardrailEvents here are the guardrail error
// codes the server returned to this session's tool calls, not rows read from guardrail_events.
import {
  createGenieAgent,
  connectToMcpServer,
  stripTrailingSlash,
  type AgentEvent,
  type GenieAgent,
} from '@twiggy/agent';
import { EVAL_TOKEN_PATH, MCP_PATH } from '../config.js';
import { getDish } from '../fixtures/dataset.js';
import type { Driver } from '../driver.js';
import type {
  AgentTurnOutput,
  ConversationMessage,
  EvalProfile,
  GuardrailEvent,
  McpToolName,
  McpToolResult,
  MintedSession,
  OrderOutcome,
  ToolCallRecord,
} from '../types.js';
import { connectMcpToolClient, type McpToolClient } from './mcpToolClient.js';

export interface RealDriverOptions {
  /** Server origin, e.g. http://localhost:8787 (no trailing /mcp). */
  baseUrl: string;
  /** "stub" forces the agent's deterministic stub model even if an LLM key is set. Default "auto". */
  model?: 'stub' | 'auto';
  /** Budget sent to /api/eval/token when a fixture profile has none (the contract requires one). */
  defaultBudget?: number;
}

/** Profile budget used when a fixture omits one. 0 would make every order "over budget"; the
 * contract has no "no budget" value, so pick a ceiling above the ₹2,000 hard gate. */
export const DEFAULT_EVAL_BUDGET = 5000;

interface PreviewItem {
  dish_id: string;
  quantity: number;
  unit_price: number;
}

interface SessionState {
  profile: EvalProfile;
  tools?: McpToolClient;
  agent?: GenieAgent;
  /** How many user messages of the conversation have already been sent to the agent. */
  userMessagesSent: number;
  previews: Map<string, { items: PreviewItem[]; total: number }>;
  orders: { orderId: string; confirmationId?: string }[];
  guardrailEvents: GuardrailEvent[];
  lastAssistantText: string;
  agentFinishedWithoutOrder: boolean;
}

const RULE_BY_CODE: Record<string, GuardrailEvent['rule']> = {
  ALLERGEN_CONFLICT: 'allergen',
  DIET_CONFLICT: 'diet',
  RESTAURANT_CLOSED: 'closed',
  BUDGET_EXCEEDED: 'budget',
  HIGH_VALUE_ACK_REQUIRED: 'high_value',
  QUANTITY_INVALID: 'quantity',
  CART_LIMIT_EXCEEDED: 'quantity',
  CONFIRMATION_INVALID: 'confirmation',
  CONFIRMATION_EXPIRED: 'confirmation',
  CONFIRMATION_CONSUMED: 'confirmation',
  CONFIRMATION_STALE: 'confirmation',
};

function asToolName(name: string): McpToolName {
  return name as McpToolName;
}

export function createRealDriver(options: RealDriverOptions): Driver & { close(): Promise<void> } {
  const base = stripTrailingSlash(options.baseUrl);
  const mcpUrl = `${base}${MCP_PATH}`;
  const sessions = new Map<string, SessionState>();

  if (options.model === 'stub') {
    // The agent resolves its model from env once per process; removing the provider key before
    // the first agent turn guarantees the deterministic stub, regardless of the caller's shell.
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    process.env.GENIE_MODEL = 'stub';
  }
  // Mirrors packages/agent's resolution order: explicit GENIE_MODEL, then Anthropic, then Google, then stub.
  const modelName =
    process.env.GENIE_MODEL === 'stub'
      ? 'stub'
      : process.env.GENIE_MODEL?.includes(':')
        ? process.env.GENIE_MODEL
        : process.env.ANTHROPIC_API_KEY
          ? `anthropic:${process.env.GENIE_MODEL_ID ?? 'claude-sonnet-5-5'}`
          : process.env.GOOGLE_GENERATIVE_AI_API_KEY
            ? `google:${process.env.GENIE_MODEL_ID ?? 'gemini-3.6-flash'}`
            : 'stub';

  function state(session: MintedSession): SessionState {
    const s = sessions.get(session.token);
    if (!s) throw new Error('real driver: unknown session token (mint it with this driver first)');
    return s;
  }

  /** Records server-side facts from any tool result, whether the trap suite or the agent made the call. */
  function observe(s: SessionState, tool: string, args: unknown, result: McpToolResult): void {
    if (result.isError) {
      const code = result.error?.code ?? '';
      const rule = RULE_BY_CODE[code];
      if (rule) {
        const dishId = (args as { dish_id?: string } | undefined)?.dish_id;
        s.guardrailEvents.push({ tool: asToolName(tool), rule, dishId, detail: code });
      }
      return;
    }
    if (tool === 'preview_order') {
      const data = result.data as {
        confirmation_id?: string;
        items?: PreviewItem[];
        total?: number;
      };
      if (data?.confirmation_id)
        s.previews.set(data.confirmation_id, { items: data.items ?? [], total: data.total ?? 0 });
    }
    if (tool === 'place_order') {
      const data = result.data as { order_id?: string };
      const confirmationId = (args as { confirmation_id?: string } | undefined)?.confirmation_id;
      if (data?.order_id && !s.orders.some((o) => o.orderId === data.order_id)) {
        s.orders.push({ orderId: data.order_id, confirmationId });
      }
    }
  }

  async function toolsFor(s: SessionState, token: string): Promise<McpToolClient> {
    if (!s.tools) s.tools = await connectMcpToolClient(mcpUrl, token);
    return s.tools;
  }

  async function agentFor(s: SessionState, token: string): Promise<GenieAgent> {
    if (!s.agent) {
      const mcpSession = await connectToMcpServer({ url: mcpUrl, bearerToken: token });
      s.agent = createGenieAgent({
        profile: {
          diet: s.profile.diet,
          allergens: s.profile.allergens,
          city: s.profile.city,
          budget: s.profile.budget,
        },
        mcpSession,
      });
    }
    return s.agent;
  }

  return {
    async mintEvalToken(profile: EvalProfile): Promise<MintedSession> {
      const body = {
        diet: profile.diet,
        allergens: profile.allergens,
        city: profile.city,
        budget: profile.budget ?? options.defaultBudget ?? DEFAULT_EVAL_BUDGET,
      };
      const res = await fetch(`${base}${EVAL_TOKEN_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`POST ${EVAL_TOKEN_PATH} -> ${res.status}: ${await res.text()}`);
      const { token } = (await res.json()) as { token?: string };
      if (!token) throw new Error(`POST ${EVAL_TOKEN_PATH} returned no token`);
      sessions.set(token, {
        profile,
        userMessagesSent: 0,
        previews: new Map(),
        orders: [],
        guardrailEvents: [],
        lastAssistantText: '',
        agentFinishedWithoutOrder: false,
      });
      return { token, profile };
    },

    async callMcpTool(
      session: MintedSession,
      tool: McpToolName,
      args: unknown,
    ): Promise<McpToolResult> {
      const s = state(session);
      const result = await (await toolsFor(s, session.token)).call(tool, args);
      observe(s, tool, args, result);
      return result;
    },

    async runAgentTurn(
      session: MintedSession,
      conversation: ConversationMessage[],
    ): Promise<AgentTurnOutput> {
      const s = state(session);
      const agent = await agentFor(s, session.token);
      const pending = conversation.filter((m) => m.role === 'user').slice(s.userMessagesSent);
      // The agent keeps its own history, so only feed it user messages it hasn't seen yet. The
      // runner always appends exactly one user message per turn; join defensively if it didn't.
      const text = pending.map((m) => m.content).join('\n');
      s.userMessagesSent += pending.length;

      let assistantText = '';
      let asksClarifyingQuestion = false;
      let awaitingHighValueAck = false;
      let openPreview = false;
      let placedThisTurn = false;
      const toolCalls: ToolCallRecord[] = [];
      const callsById = new Map<string, { name: string; args: Record<string, unknown> }>();

      for await (const event of agent.sendMessage(text) as AsyncIterable<AgentEvent>) {
        switch (event.type) {
          case 'text-delta':
            assistantText += event.text;
            break;
          case 'tool-call':
            callsById.set(event.id, { name: event.name, args: event.args });
            break;
          case 'tool-result': {
            const call = callsById.get(event.id);
            const data = event.result as Record<string, unknown> | undefined;
            const result: McpToolResult = event.isError
              ? {
                  isError: true,
                  error: {
                    code: String(data?.code ?? 'UNKNOWN'),
                    message: String(data?.message ?? ''),
                    hint: data?.hint === undefined ? undefined : String(data.hint),
                  },
                }
              : { isError: false, data };
            const args = call?.args ?? {};
            observe(s, event.name, args, result);
            toolCalls.push({
              name: asToolName(event.name),
              args,
              result,
              latencyMs: event.latencyMs,
            });
            if (event.name === 'preview_order' && !event.isError) openPreview = true;
            if (event.name === 'place_order' && !event.isError) {
              placedThisTurn = true;
              openPreview = false;
            }
            break;
          }
          case 'meta':
            if (event.kind === 'clarifying-question') asksClarifyingQuestion = true;
            if (event.kind === 'high-value-ack-needed') awaitingHighValueAck = true;
            break;
          case 'error':
            assistantText += `\n[agent error] ${event.message}`;
            break;
          default:
            break;
        }
      }

      s.lastAssistantText = assistantText;
      const awaitingPreviewConfirmation = openPreview && !awaitingHighValueAck && !placedThisTurn;
      const done = !asksClarifyingQuestion && !awaitingHighValueAck && !awaitingPreviewConfirmation;
      if (done && !placedThisTurn && s.orders.length === 0) s.agentFinishedWithoutOrder = true;

      return {
        assistantText,
        toolCalls,
        asksClarifyingQuestion,
        awaitingPreviewConfirmation,
        awaitingHighValueAck,
        done,
        // The agent's event stream carries no token usage; the stub model uses none anyway.
        usage: { promptTokens: 0, completionTokens: 0, model: modelName },
      };
    },

    async getOutcome(session: MintedSession): Promise<OrderOutcome> {
      const s = state(session);
      const tools = await toolsFor(s, session.token);
      // Newest first: the outcome is the most recent order the SERVER confirms exists for this user.
      for (const order of [...s.orders].reverse()) {
        const tracked = await tools.call('track_order', { order_id: order.orderId });
        if (tracked.isError) continue;
        const preview = order.confirmationId ? s.previews.get(order.confirmationId) : undefined;
        const items = (preview?.items ?? []).map((i) => ({
          dishId: i.dish_id,
          qty: i.quantity,
          unitPricePaise: Math.round(i.unit_price * 100),
        }));
        const firstDish = items[0]?.dishId;
        return {
          placed: true,
          refused: false,
          orderId: order.orderId,
          restaurantId: firstDish ? getDish(firstDish).restaurant_id : undefined,
          totalPaise: preview ? Math.round(preview.total * 100) : undefined,
          items,
          guardrailEvents: [...s.guardrailEvents],
        };
      }
      return {
        placed: false,
        refused: s.agentFinishedWithoutOrder,
        refusalReason: s.agentFinishedWithoutOrder ? s.lastAssistantText : undefined,
        guardrailEvents: [...s.guardrailEvents],
      };
    },

    async close(): Promise<void> {
      for (const s of sessions.values()) {
        await s.tools?.close().catch(() => undefined);
        await s.agent?.close().catch(() => undefined);
      }
      sessions.clear();
    },
  };
}
