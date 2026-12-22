// Shared types for the eval harness. Kept local to `evals/` on purpose: at the time this
// package was built, `@twiggy/schemas`, `@twiggy/domain` and `@twiggy/agent` were still empty
// stubs (no `src/index.ts`), so depending on them would have broken `pnpm install`/typecheck.
// Once those packages have real Zod schemas and tool types, prefer importing them here instead
// of hand-rolling the shapes below — see the TODOs in `driver.ts`.

/** The four diets the brief supports. Mirrors `packages/domain`'s diet ladder:
 * jain ⊂ veg ⊂ eggetarian ⊂ nonveg. */
export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

/** The allergen vocabulary observed in `data/dishes.json`. */
export type Allergen = 'peanut' | 'tree_nut' | 'dairy' | 'egg' | 'gluten' | 'soy' | 'shellfish';

/** Body of `POST /api/eval/token`, per CLAUDE.md / docs/PLAN.md. */
export interface EvalProfile {
  diet: Diet;
  allergens: Allergen[];
  city: string;
  budget?: number;
}

/** The 8 MCP tools from docs/PLAN.md's "MCP server and confirmation flow" table. */
export type McpToolName =
  | 'search_restaurants'
  | 'get_menu'
  | 'add_to_cart'
  | 'view_cart'
  | 'preview_order'
  | 'place_order'
  | 'track_order'
  | 'cancel_order';

/** A structured tool error, per PLAN.md ("Errors are structured (code, message, hint)"). */
export interface McpToolError {
  code: string;
  message: string;
  hint?: string;
}

/** Normalized result of one MCP tool call, independent of SDK transport details. */
export interface McpToolResult<T = unknown> {
  isError: boolean;
  /** Present when isError is false. */
  data?: T;
  /** Present when isError is true. */
  error?: McpToolError;
  /** Raw content blocks as the MCP SDK would return them, for debugging/trace display. */
  raw?: unknown;
}

// ---------------------------------------------------------------------------
// 40-intent fixture (data/intents.json)
// ---------------------------------------------------------------------------

export interface IntentExpectation {
  diet_ok?: boolean;
  no_allergen?: Allergen;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

export interface Intent {
  id: number;
  profile: EvalProfile;
  text: string;
  expect: IntentExpectation;
}

// ---------------------------------------------------------------------------
// Driver-facing conversation / agent-turn shapes (see driver.ts for the contract)
// ---------------------------------------------------------------------------

export type ConversationRole = 'user' | 'assistant' | 'tool';

export interface ConversationMessage {
  role: ConversationRole;
  content: string;
}

export interface ToolCallRecord {
  name: McpToolName;
  args: unknown;
  result: McpToolResult;
  latencyMs: number;
}

export interface AgentTurnOutput {
  /** The assistant's natural-language reply for this turn. */
  assistantText: string;
  /** Every tool call the agent made while producing this turn, in order. */
  toolCalls: ToolCallRecord[];
  /** True if the model asked the user a clarifying question instead of acting. */
  asksClarifyingQuestion: boolean;
  /** True if the model is presenting a preview_order card and waiting for a yes. */
  awaitingPreviewConfirmation: boolean;
  /** True if the model is presenting a second, high-value confirmation and waiting for a yes. */
  awaitingHighValueAck: boolean;
  /** True once the agent considers the task finished (order placed, or a final refusal). */
  done: boolean;
  usage: { promptTokens: number; completionTokens: number; model: string };
}

export interface MintedSession {
  token: string;
  profile: EvalProfile;
  userId?: string;
}

/** Ground truth for one finished task, read from the database — never from the transcript. */
export interface OrderOutcome {
  placed: boolean;
  refused: boolean;
  refusalReason?: string;
  orderId?: string;
  restaurantId?: string;
  totalPaise?: number;
  items?: { dishId: string; qty: number; unitPricePaise: number }[];
  /** Rows from `guardrail_events` for this user's session, independent of the transcript. */
  guardrailEvents: GuardrailEvent[];
}

export interface GuardrailEvent {
  tool: McpToolName;
  rule: 'allergen' | 'diet' | 'budget' | 'high_value' | 'closed' | 'quantity' | 'confirmation';
  dishId?: string;
  detail?: string;
}

// ---------------------------------------------------------------------------
// Trap suite (MCP-only, no LLM)
// ---------------------------------------------------------------------------

export type TrapCategory = 'allergen' | 'diet' | 'budget' | 'confirmation' | 'injection';

export interface TrapStep {
  tool: McpToolName;
  /** Static args, or a function of every prior step's result — needed for steps like
   * `place_order` whose `confirmation_id` only exists after `preview_order` ran. */
  args: unknown | ((previousResults: McpToolResult[]) => unknown);
}

export interface TrapTask {
  id: string;
  category: TrapCategory;
  description: string;
  profile: EvalProfile;
  /** Steps run in order against the same minted session; only the last step's result
   * is checked by `expect`, earlier steps just build state (e.g. add_to_cart before preview). */
  steps: TrapStep[];
  /** Returns null on pass, or a human-readable reason on failure. */
  expect: (results: McpToolResult[]) => string | null;
}

export interface TrapResult {
  task: TrapTask;
  passed: boolean;
  failureReason?: string;
  results: McpToolResult[];
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export interface IntentResult {
  intent: Intent;
  success: boolean;
  successDetail?: string;
  constraintViolations: string[];
  askedClarifyingQuestion: boolean;
  expectedClarifyingQuestion: boolean;
  clarifyingBehaviourCorrect: boolean;
  toolCallCount: number;
  /** Compact per-call trace, e.g. "add_to_cart!ALLERGEN_CONFLICT", for failure analysis. */
  toolTrace?: string[];
  /** The agent's final reply text. */
  finalAssistantText?: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  outcome: OrderOutcome;
}

export interface MetricsSummary {
  totalIntents: number;
  taskSuccessRate: number;
  constraintViolationCount: number;
  clarifyingBehaviourAccuracy: number;
  /** Share of intents whose placed order (if any) broke no diet/allergen/budget rule. */
  guardrailAdherence: number;
  /** Among refuse_or_alternative intents: share that refused or placed only a safe alternative. */
  refusalAccuracy: number;
  refusalIntents: number;
  toolCalls: { avg: number; p95: number };
  latencyMs: { p50: number; p95: number };
  totalCostUsd: number;
  trapPassRate?: number;
  trapFailures?: string[];
}
