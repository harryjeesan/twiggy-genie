// THE isolated module. This file is the only place in `evals/` that chooses whether the harness
// talks to a real running stack (src/real/) or the in-memory fake (src/fake/). Every other module
// (agentRunner, trapRunner, metrics, report, the CLIs) only ever sees the `Driver` interface below.
//
// - createFakeDriver(): self-contained fake MCP server + rule-based fake agent. Default; unit tests.
// - createRealDriver({ baseUrl }): HTTP to a live apps/server (POST /api/eval/token, the MCP SDK
//   client over Streamable HTTP to /mcp, and @twiggy/agent's createGenieAgent). See
//   src/real/createRealDriver.ts for how each method maps onto the real stack.
import { SERVER_URL } from './config.js';
import { createFakeDriver } from './fake/createFakeDriver.js';
import { createRealDriver } from './real/createRealDriver.js';
import type {
  AgentTurnOutput,
  ConversationMessage,
  EvalProfile,
  McpToolName,
  McpToolResult,
  MintedSession,
  OrderOutcome,
} from './types.js';

export interface Driver {
  /** POST /api/eval/token with the given profile; mints a brand-new user + bearer token. */
  mintEvalToken(profile: EvalProfile): Promise<MintedSession>;
  /** Calls one MCP tool directly over the Streamable HTTP transport. No LLM involved — this is
   * what the trap suite uses exclusively. */
  callMcpTool(session: MintedSession, tool: McpToolName, args: unknown): Promise<McpToolResult>;
  /** Runs one turn of the Genie agent loop headlessly, given the conversation so far. */
  runAgentTurn(
    session: MintedSession,
    conversation: ConversationMessage[],
  ): Promise<AgentTurnOutput>;
  /** Reads the ground-truth outcome (order placed/refused, guardrail events) from the database. */
  getOutcome(session: MintedSession): Promise<OrderOutcome>;
}

export { createFakeDriver, createRealDriver };

export interface DriverSelection {
  kind: 'fake' | 'real';
  baseUrl: string;
  model: 'stub' | 'auto';
}

/** Parses `--driver fake|real`, `--base-url <url>` and `--model stub|auto` from argv. Env fallbacks:
 * `EVAL_DRIVER`, `TWIGGY_SERVER_URL` (setting it alone also selects the real driver), `EVAL_MODEL`. */
export function parseDriverArgs(argv: string[] = process.argv.slice(2)): DriverSelection {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    if (i >= 0) return argv[i + 1];
    const eq = argv.find((a) => a.startsWith(`${name}=`));
    return eq?.slice(name.length + 1);
  };
  const baseUrl = flag('--base-url') ?? SERVER_URL;
  const kindRaw =
    flag('--driver') ??
    process.env.EVAL_DRIVER ??
    (process.env.TWIGGY_SERVER_URL ? 'real' : 'fake');
  if (kindRaw !== 'fake' && kindRaw !== 'real' && kindRaw !== 'live') {
    throw new Error(`--driver must be "fake" or "real", got "${kindRaw}"`);
  }
  const modelRaw = flag('--model') ?? process.env.EVAL_MODEL ?? 'auto';
  if (modelRaw !== 'stub' && modelRaw !== 'auto')
    throw new Error(`--model must be "stub" or "auto", got "${modelRaw}"`);
  return { kind: kindRaw === 'fake' ? 'fake' : 'real', baseUrl, model: modelRaw };
}

/** Builds the selected driver. `close()` releases MCP connections (a no-op for the fake). */
export function createDriver(
  selection: DriverSelection = parseDriverArgs(),
): Driver & { close(): Promise<void> } {
  if (selection.kind === 'real')
    return createRealDriver({ baseUrl: selection.baseUrl, model: selection.model });
  return { ...createFakeDriver(), close: async () => undefined };
}
