// Wires the in-memory fake MCP server (fakeMcpServer.ts) and the rule-based fake agent
// (fakeAgent.ts) into the `Driver` interface from driver.ts, so the rest of the harness can run
// today without a live server. See driver.ts's header comment for how to replace this with a
// real driver once Teams 1-3 have a running stack.
import { performance } from 'node:perf_hooks';
import { createSession, FakeMcpServer } from './fakeMcpServer.js';
import { runFakeAgentTurn } from './fakeAgent.js';
import type { Driver } from '../driver.js';
import type {
  AgentTurnOutput,
  ConversationMessage,
  EvalProfile,
  McpToolName,
  McpToolResult,
  MintedSession,
  OrderOutcome,
} from '../types.js';

export function createFakeDriver(): Driver {
  const server = new FakeMcpServer();

  return {
    async mintEvalToken(profile: EvalProfile): Promise<MintedSession> {
      const state = createSession(profile);
      server.register(state);
      return { token: state.token, profile };
    },

    async callMcpTool(
      session: MintedSession,
      tool: McpToolName,
      args: unknown,
    ): Promise<McpToolResult> {
      const start = performance.now();
      const result = server.call(
        session.token,
        tool as never,
        (args ?? {}) as Record<string, unknown>,
      );
      // Latency is near-zero for the fake driver; a live driver's network latency is what the
      // "latency" metric in docs/PLAN.md's evals table is actually meant to capture.
      void (performance.now() - start);
      return result;
    },

    async runAgentTurn(
      session: MintedSession,
      conversation: ConversationMessage[],
    ): Promise<AgentTurnOutput> {
      return runFakeAgentTurn(server, session.token, session.profile, conversation);
    },

    async getOutcome(session: MintedSession): Promise<OrderOutcome> {
      return server.outcomeFor(session.token);
    },
  };
}
