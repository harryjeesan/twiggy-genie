// Config and constants for the eval harness. Nothing here talks to the network directly —
// that's `driver.ts`'s job — this just centralizes the knobs so `agentRunner.ts`,
// `metrics.ts` and the CLIs don't scatter magic numbers.

/** Base URL of the running Commerce API + MCP server. Only read by the live driver. */
export const SERVER_URL = process.env.TWIGGY_SERVER_URL ?? 'http://localhost:8787';

/** Path of the eval token endpoint, per CLAUDE.md's required contract. */
export const EVAL_TOKEN_PATH = '/api/eval/token';

/** Path the MCP Streamable HTTP transport is mounted at, per docs/PLAN.md. */
export const MCP_PATH = '/mcp';

/**
 * USD price per 1K tokens, by model name, used to turn AI SDK usage counts into a cost figure
 * for the "Cost" metric in docs/PLAN.md's evals table. Update this table (or override via
 * `EVAL_PRICE_TABLE_JSON`, a JSON blob of the same shape) when the hosted model is picked —
 * these are placeholders until M5/M6 land.
 */
export interface ModelPrice {
  promptPer1k: number;
  completionPer1k: number;
}

const DEFAULT_PRICE_TABLE: Record<string, ModelPrice> = {
  'gemini-1.5-flash': { promptPer1k: 0.000075, completionPer1k: 0.0003 },
  'gemini-2.0-flash': { promptPer1k: 0.0001, completionPer1k: 0.0004 },
  'gpt-4o-mini': { promptPer1k: 0.00015, completionPer1k: 0.0006 },
  'claude-haiku': { promptPer1k: 0.0008, completionPer1k: 0.004 },
  /** Used by the fake in-memory driver and any model not in this table. */
  fake: { promptPer1k: 0, completionPer1k: 0 },
};

export function getPriceTable(): Record<string, ModelPrice> {
  const override = process.env.EVAL_PRICE_TABLE_JSON;
  if (!override) return DEFAULT_PRICE_TABLE;
  try {
    return { ...DEFAULT_PRICE_TABLE, ...(JSON.parse(override) as Record<string, ModelPrice>) };
  } catch {
    return DEFAULT_PRICE_TABLE;
  }
}

export function costUsd(model: string, promptTokens: number, completionTokens: number): number {
  const price = getPriceTable()[model] ?? DEFAULT_PRICE_TABLE['fake']!;
  return (
    (promptTokens / 1000) * price.promptPer1k + (completionTokens / 1000) * price.completionPer1k
  );
}

/** High-value acknowledgement threshold, in rupees, per docs/PLAN.md. */
export const HIGH_VALUE_THRESHOLD_RUPEES = 2000;

/** add_to_cart quantity cap, per docs/PLAN.md's "Quantity sanity" guardrail. */
export const MAX_QUANTITY_PER_ITEM = 20;

/** A turn counter cap: the agent gets at most this many clarifying questions per task. */
export const MAX_CLARIFICATIONS_PER_TASK = 1;

/** Safety valve so a broken agent loop can't spin forever in the runner. */
export const MAX_TURNS_PER_TASK = 8;
