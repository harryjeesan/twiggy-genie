/**
 * Public surface of @twiggy/agent.
 *
 * Typical headless usage (what `evals/` should do):
 *
 *   import { connectWithEnv, createGenieAgent } from "@twiggy/agent";
 *
 *   // Real server: TWIGGY_API_URL=http://localhost:8787 (mints a dev token), or
 *   // TWIGGY_MCP_URL + TWIGGY_MCP_TOKEN. Unset: in-process mock fixture server.
 *   const { session: mcpSession } = await connectForProfile(profile);
 *   const agent = createGenieAgent({ profile, mcpSession });
 *   for await (const event of agent.sendMessage("order me a cheap dinner")) {
 *     // event.type: "text-delta" | "tool-call" | "tool-result" | "meta" | "error" | "done"
 *   }
 *   await agent.close();
 *
 * Against the mock server (no real /mcp yet): start it with
 * `pnpm --filter @twiggy/agent mock-mcp`, mint a token with
 * `mintMockToken` or `POST /mock/eval-token`, and use the same code above.
 */

export * from './types';
export * from './events';
export {
  connectToMcpServer,
  connectWithEnv,
  connectForProfile,
  withGatedTools,
  normalizeMcpTools,
  parseCallToolResult,
  McpToolError,
  type GenieMcpSession,
  type CallToolJson,
  type ProfileMcpConnection,
} from './mcp-client';
export {
  createGenieAgent,
  cancelledNote,
  cartEditedNote,
  SESSION_LIMIT_MESSAGE,
  type GenieAgent,
  type GenieAgentOptions,
  type GenieAgentState,
} from './agent';
export { createLlmTurnModel, isTransientModelError, type LlmTurnModel } from './llm-turn-model';
export {
  resolveMcpTarget,
  resolveRealMcpConnection,
  mintEvalToken,
  getAgentConfig,
  stripTrailingSlash,
  type McpTarget,
  type ResolvedMcpConnection,
} from './config';
export {
  resolveLanguageModel,
  resetModelCache,
  chooseModel,
  chooseFallbackModelId,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_GOOGLE_MODEL,
  type ResolvedModel,
  type ModelChoice,
} from './model';
export {
  createHttpRecentOrdersSource,
  createStaticRecentOrdersSource,
  parseRecentOrders,
  suggestUsual,
  type RecentOrder,
  type RecentOrderItem,
  type RecentOrdersSource,
  type UsualSuggestion,
} from './memory';
export {
  createConfirmationGateState,
  canPlaceOrder,
  isAffirmative,
  shouldAcknowledgeHighValue,
  ConfirmationGateBlockedError,
  type ConfirmationGateState,
} from './policy/confirmation-gate';
export { extractIntent, type ExtractedIntent } from './policy/intent';
export {
  mintMockToken,
  resetMockState,
  setMockClock,
  istClockAt,
  startMockMcpServer,
  type MockClock,
  type MintTokenInput,
  type RunningMockMcpServer,
} from './mock-mcp/server';
export {
  transcribeAudio,
  normalizeAudioType,
  MAX_AUDIO_BYTES,
  TranscriptionUnavailableError,
} from './transcribe';
