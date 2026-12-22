/**
 * The "real model" TurnModel: wraps Vercel AI SDK's `streamText` and
 * adapts its `fullStream` into our provider-agnostic `AgentEvent` stream.
 *
 * Exercised end to end by `test/llm-turn-model.e2e.test.ts`, which drives
 * this exact code (real `streamText`, real MCP client, real tool execution)
 * with the AI SDK's `MockLanguageModelV4` scripted to emit tool calls.
 *
 * Tool results: the tools passed in are normalized (`normalizeMcpTools` in
 * `mcp-client.ts`), so a `tool-result` part's `output` is already the parsed
 * data and a tool error arrives as a `tool-error` part carrying a
 * `McpToolError` (structured `{code, message, hint}`) or a
 * `ConfirmationGateBlockedError`. Both become `tool-result` events with
 * `isError: true`, the same shape the stub path emits.
 *
 * Conversation memory (M5): this turn model keeps its own AI SDK transcript
 * (`ModelMessage[]`, including tool calls and tool results) across turns,
 * so the model can still see dish ids and the previewed `confirmation_id` on
 * the user's "yes" turn. Tool outputs from older turns are compacted to keep
 * the prompt small. One instance per conversation (the agent creates one).
 */
import { streamText, stepCountIs, type LanguageModel, type ModelMessage, type ToolSet } from 'ai';
import type { AgentEvent, TurnModel, TurnModelContext } from './events';
import { McpToolError } from './mcp-client';
import { ConfirmationGateBlockedError } from './policy/confirmation-gate';

/** Tool outputs in turns older than this many user turns get compacted. */
const KEEP_FULL_TOOL_OUTPUT_TURNS = 2;
/** Max characters kept from a compacted tool output. */
const COMPACT_TOOL_OUTPUT_CHARS = 600;

export interface LlmTurnModel extends TurnModel {
  /** The model-facing transcript (user, assistant and tool messages). Read-only snapshot. */
  getTranscript(): ModelMessage[];
}

function toolErrorResult(error: unknown): { code: string; message: string; hint?: string } {
  if (error instanceof McpToolError) {
    return error.data as { code: string; message: string; hint?: string };
  }
  if (error instanceof ConfirmationGateBlockedError) {
    return {
      code: error.code,
      message: error.message,
      hint: 'call preview_order, show the user the total, and wait for an explicit yes in a new message',
    };
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  return {
    code: typeof code === 'string' ? code : 'TOOL_ERROR',
    message: String((error as Error | undefined)?.message ?? error),
  };
}

function compactOutput(output: unknown): unknown {
  const o = output as { type?: string; value?: unknown } | undefined;
  if (!o || (o.type !== 'json' && o.type !== 'text')) return output;
  const serialized = typeof o.value === 'string' ? o.value : JSON.stringify(o.value);
  if (serialized.length <= COMPACT_TOOL_OUTPUT_CHARS) return output;
  return {
    type: 'text',
    value: `${serialized.slice(0, COMPACT_TOOL_OUTPUT_CHARS)}... [truncated earlier tool output]`,
  };
}

/** Compacts tool-result outputs in all but the last `KEEP_FULL_TOOL_OUTPUT_TURNS` user turns. */
function compactTranscript(transcript: ModelMessage[]): void {
  let userTurnsSeen = 0;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = transcript[i]!;
    if (m.role === 'user') userTurnsSeen++;
    if (userTurnsSeen < KEEP_FULL_TOOL_OUTPUT_TURNS || m.role !== 'tool') continue;
    transcript[i] = {
      ...m,
      content: m.content.map((part) =>
        part.type === 'tool-result'
          ? ({ ...part, output: compactOutput(part.output) } as typeof part)
          : part,
      ),
    };
  }
}

export function createLlmTurnModel(model: LanguageModel): LlmTurnModel {
  const transcript: ModelMessage[] = [];

  return {
    getTranscript: () => [...transcript],

    async *run(ctx: TurnModelContext): AsyncIterable<AgentEvent> {
      // Seed from the agent's text history the first time (normally just the
      // first user message); afterwards append only the new user message.
      if (transcript.length === 0) {
        for (const m of ctx.messages) transcript.push({ role: m.role, content: m.content });
      } else {
        const last = ctx.messages[ctx.messages.length - 1];
        if (last?.role === 'user') transcript.push({ role: 'user', content: last.content });
      }

      const result = streamText({
        model,
        system: ctx.systemPrompt,
        messages: [...transcript],
        tools: ctx.tools as ToolSet,
        stopWhen: stepCountIs(ctx.maxSteps),
      });

      const callStartedAt = new Map<string, number>();

      try {
        for await (const part of result.fullStream) {
          const p = part as Record<string, unknown>;
          switch (p.type) {
            case 'text-delta': {
              const text = (p.text as string | undefined) ?? (p.textDelta as string | undefined);
              if (text) yield { type: 'text-delta', text };
              break;
            }
            case 'tool-call': {
              const id = (p.toolCallId as string) ?? crypto.randomUUID();
              callStartedAt.set(id, Date.now());
              yield {
                type: 'tool-call',
                id,
                name: (p.toolName as string) ?? 'unknown_tool',
                args:
                  (p.input as Record<string, unknown>) ?? (p.args as Record<string, unknown>) ?? {},
              };
              break;
            }
            case 'tool-result': {
              const id = (p.toolCallId as string) ?? 'unknown';
              const startedAt = callStartedAt.get(id);
              yield {
                type: 'tool-result',
                id,
                name: (p.toolName as string) ?? 'unknown_tool',
                result: (p.output as unknown) ?? (p.result as unknown),
                isError: false,
                latencyMs: startedAt ? Date.now() - startedAt : 0,
              };
              break;
            }
            case 'tool-error': {
              const id = (p.toolCallId as string) ?? 'unknown';
              const startedAt = callStartedAt.get(id);
              const name = (p.toolName as string) ?? 'unknown_tool';
              const errorResult = toolErrorResult(p.error);
              yield {
                type: 'tool-result',
                id,
                name,
                result: errorResult,
                isError: true,
                latencyMs: startedAt ? Date.now() - startedAt : 0,
              };
              if (errorResult.code === 'CONFIRMATION_GATE_BLOCKED') {
                yield { type: 'meta', kind: 'gate-blocked', detail: errorResult.message };
              } else if (name === 'place_order' && errorResult.code === 'HIGH_VALUE_ACK_REQUIRED') {
                yield { type: 'meta', kind: 'high-value-ack-needed' };
              }
              break;
            }
            case 'error': {
              yield {
                type: 'error',
                message: String(
                  (p.error as Error | undefined)?.message ?? p.error ?? 'unknown error',
                ),
              };
              break;
            }
            default:
              break;
          }
        }
        // Keep the whole turn (assistant text, tool calls, tool results) for the next turn.
        transcript.push(...(await result.responseMessages));
        compactTranscript(transcript);
      } catch (err) {
        yield { type: 'error', message: err instanceof Error ? err.message : String(err) };
      }
      yield { type: 'done' };
    },
  };
}
