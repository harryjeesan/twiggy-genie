/**
 * The streaming interface every turn model (real LLM or deterministic
 * stub) emits, and that both `apps/web` and headless callers (evals)
 * consume. Keeping this narrow and provider-agnostic is what lets
 * `agent.ts` swap `streamText` for the stub model without the UI or the
 * evals runner caring which one is driving.
 */

export interface AgentTextDeltaEvent {
  type: 'text-delta';
  text: string;
}

export interface AgentToolCallEvent {
  type: 'tool-call';
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface AgentToolResultEvent {
  type: 'tool-result';
  id: string;
  name: string;
  /** Parsed JSON result (or `{raw}` if it wasn't JSON). */
  result: unknown;
  isError: boolean;
  latencyMs: number;
}

export interface AgentMetaEvent {
  type: 'meta';
  kind: 'clarifying-question' | 'assumption' | 'gate-blocked' | 'high-value-ack-needed';
  detail?: string;
}

export interface AgentErrorEvent {
  type: 'error';
  message: string;
}

export interface AgentDoneEvent {
  type: 'done';
}

export type AgentEvent =
  | AgentTextDeltaEvent
  | AgentToolCallEvent
  | AgentToolResultEvent
  | AgentMetaEvent
  | AgentErrorEvent
  | AgentDoneEvent;

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** What a turn model needs to produce one assistant turn. */
export interface TurnModelContext {
  systemPrompt: string;
  messages: ChatTurnMessage[];
  tools: import('ai').ToolSet;
  maxSteps: number;
}

export interface TurnModel {
  run(ctx: TurnModelContext): AsyncIterable<AgentEvent>;
  /** JSON-safe snapshot of the model's own conversation state, so another process can resume it. */
  exportState?(): unknown;
  /** Restores `exportState()` output. Must ignore anything it doesn't recognise. */
  importState?(state: unknown): void;
  /**
   * Adds an exchange that happened outside a model turn (e.g. the UI's Cancel button) to the
   * model's own transcript, so later turns know about it.
   */
  recordExchange?(user: string, assistant: string): void;
}
