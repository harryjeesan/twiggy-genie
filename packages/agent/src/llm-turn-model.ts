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
 * `exportState`/`importState` carry that transcript between processes (the
 * web app stores it with the chat session), capped at `MAX_TRANSCRIPT_TURNS`.
 *
 * Reliability:
 *   - Fallback: if the primary model is overloaded or rate limited (503/429)
 *     before anything was streamed, the turn is retried once on `fallback`.
 *   - Overload mid-answer is handled like a stall (below).
 *   - Stalls: a model that goes silent (no stream part for `stallMs`, not
 *     counting time spent inside our own tools) is aborted. The tool calls
 *     and results it already produced are kept, and `fallback` continues the
 *     turn from there, so no tool runs twice.
 *   - Always reply: if the step limit ends the turn right after tool results
 *     (no closing text), one more call with tools disabled writes the reply.
 */
import {
  NoSuchToolError,
  streamText,
  stepCountIs,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import type { AgentEvent, TurnModel, TurnModelContext } from './events';
import { McpToolError } from './mcp-client';
import { ConfirmationGateBlockedError } from './policy/confirmation-gate';

/** Tool outputs in turns older than this many user turns get compacted. */
const KEEP_FULL_TOOL_OUTPUT_TURNS = 2;
/** Max characters kept from a compacted tool output. */
const COMPACT_TOOL_OUTPUT_CHARS = 600;
/** User turns kept in the transcript; older ones are dropped (the agent's text history remains). */
const MAX_TRANSCRIPT_TURNS = 20;

export interface LlmTurnModelOptions {
  /** Backup model for overload / rate-limit errors and stalls (see `model.ts`). */
  fallback?: LanguageModel;
  /** Silence (ms) after which a model call counts as stalled. Default `GENIE_MODEL_STALL_MS` or 25000. */
  stallMs?: number;
}

function defaultStallMs(): number {
  const n = Number(process.env.GENIE_MODEL_STALL_MS ?? '25000');
  return Number.isFinite(n) && n > 0 ? n : 25_000;
}

type TurnState = { emitted: boolean; textSinceTools: string; calledTool: boolean };

/**
 * Rebuilds the AI SDK messages of a partial turn from what was streamed, so a
 * stalled turn can be continued by another model. Only tool calls that got a
 * result are kept (a dangling call would make the next prompt invalid).
 */
class TurnRecorder {
  private readonly msgs: Array<{
    role: 'assistant' | 'tool';
    content: Array<Record<string, unknown>>;
  }> = [];

  private last() {
    return this.msgs[this.msgs.length - 1];
  }

  text(t: string): void {
    const last = this.last();
    if (last?.role === 'assistant') {
      const tail = last.content[last.content.length - 1];
      if (tail?.type === 'text') tail.text = String(tail.text) + t;
      else last.content.push({ type: 'text', text: t });
    } else this.msgs.push({ role: 'assistant', content: [{ type: 'text', text: t }] });
  }

  call(toolCallId: string, toolName: string, input: unknown): void {
    const part = { type: 'tool-call', toolCallId, toolName, input };
    const last = this.last();
    if (last?.role === 'assistant') last.content.push(part);
    else this.msgs.push({ role: 'assistant', content: [part] });
  }

  result(toolCallId: string, toolName: string, value: unknown, isError: boolean): void {
    const part = {
      type: 'tool-result',
      toolCallId,
      toolName,
      output: { type: isError ? 'error-json' : 'json', value: (value ?? null) as unknown },
    };
    const last = this.last();
    if (last?.role === 'tool') last.content.push(part);
    else this.msgs.push({ role: 'tool', content: [part] });
  }

  messages(): ModelMessage[] {
    const answered = new Set<string>();
    for (const m of this.msgs)
      if (m.role === 'tool') for (const p of m.content) answered.add(String(p.toolCallId));
    const out: ModelMessage[] = [];
    for (const m of this.msgs) {
      const content = m.content.filter(
        (p) => p.type !== 'tool-call' || answered.has(String(p.toolCallId)),
      );
      if (content.length) out.push({ role: m.role, content } as unknown as ModelMessage);
    }
    return out;
  }
}

class ModelStalled extends Error {
  constructor(readonly partial: ModelMessage[]) {
    super('The model stopped responding.');
  }
}

/** Overload, unavailable, or rate limited: worth one retry on the backup model. */
export function isTransientModelError(error: unknown): boolean {
  const e = error as { statusCode?: unknown; status?: unknown; message?: unknown } | undefined;
  const status = Number(e?.statusCode ?? e?.status);
  if (status === 429 || status === 503 || status === 529 || status === 502) return true;
  const msg = String(e?.message ?? error ?? '').toLowerCase();
  return /overloaded|high demand|unavailable|rate limit|resource exhausted|resource_exhausted|quota|\b(429|503|529)\b/.test(
    msg,
  );
}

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
  if (NoSuchToolError.isInstance(error)) {
    // place_order is only offered once the user has confirmed a preview in a new message.
    return error.toolName === 'place_order'
      ? {
          code: 'CONFIRMATION_GATE_BLOCKED',
          message: 'place_order is not available until the user confirms the preview.',
          hint: 'Show the preview and ask the user to reply yes; place the order in the next turn.',
        }
      : { code: 'UNKNOWN_TOOL', message: `There is no tool called ${error.toolName}.` };
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  const hint = (error as { hint?: unknown } | undefined)?.hint;
  return {
    code: typeof code === 'string' ? code : 'TOOL_ERROR',
    message: String((error as Error | undefined)?.message ?? error),
    ...(typeof hint === 'string' ? { hint } : {}),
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

/** Drops the oldest user turns (with their tool calls and results) beyond `MAX_TRANSCRIPT_TURNS`. */
function trimTranscript(transcript: ModelMessage[]): void {
  const userIdx: number[] = [];
  transcript.forEach((m, i) => {
    if (m.role === 'user') userIdx.push(i);
  });
  if (userIdx.length <= MAX_TRANSCRIPT_TURNS) return;
  transcript.splice(0, userIdx[userIdx.length - MAX_TRANSCRIPT_TURNS]!);
}

const ROLES = new Set(['user', 'assistant', 'tool', 'system']);
function isModelMessageArray(value: unknown): value is ModelMessage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (m) =>
        m !== null &&
        typeof m === 'object' &&
        ROLES.has((m as { role?: unknown }).role as string) &&
        (typeof (m as { content?: unknown }).content === 'string' ||
          Array.isArray((m as { content?: unknown }).content)),
    )
  );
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

export function createLlmTurnModel(
  model: LanguageModel,
  options: LlmTurnModelOptions = {},
): LlmTurnModel {
  const transcript: ModelMessage[] = [];
  const models = options.fallback ? [model, options.fallback] : [model];

  const stallMs = options.stallMs ?? defaultStallMs();

  /**
   * One streamText call, adapted to AgentEvents. Throws `TransientBeforeOutput`
   * to request a fallback, or `ModelStalled` (with the partial turn) when the
   * model goes silent.
   */
  async function* streamOnce(
    ctx: TurnModelContext,
    m: LanguageModel,
    canFallback: boolean,
    state: TurnState,
    extra?: { toolsOff: boolean },
  ): AsyncGenerator<AgentEvent, ModelMessage[] | undefined> {
    const abort = new AbortController();
    const recorder = new TurnRecorder();
    let stalled = false;
    let pendingTools = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer =
        pendingTools > 0
          ? undefined // our own tool is running: not the model's silence
          : setTimeout(() => {
              stalled = true;
              abort.abort();
            }, stallMs);
    };

    const result = streamText({
      model: m,
      system: extra?.toolsOff
        ? `${ctx.systemPrompt}\n\nYou have finished using tools for this message. Now reply to the user in plain text: summarise what you found or did and what they should do next. Do not call any tools.`
        : ctx.systemPrompt,
      messages: [...transcript],
      tools: ctx.tools as ToolSet,
      ...(extra?.toolsOff
        ? { toolChoice: 'none' as const }
        : { stopWhen: stepCountIs(ctx.maxSteps) }),
      // With a backup, hand over at once: retrying an overloaded or out-of-quota model only burns quota.
      maxRetries: canFallback ? 0 : 1,
      abortSignal: abort.signal,
    });

    const callStartedAt = new Map<string, number>();
    try {
      arm();
      for await (const part of result.fullStream) {
        const p = part as Record<string, unknown>;
        if (p.type === 'tool-call') pendingTools++;
        if (p.type === 'tool-result' || p.type === 'tool-error')
          pendingTools = Math.max(0, pendingTools - 1);
        arm();
        if (stalled) break;
        switch (p.type) {
          case 'text-delta': {
            const text = (p.text as string | undefined) ?? (p.textDelta as string | undefined);
            if (text) {
              state.emitted = true;
              state.textSinceTools += text;
              recorder.text(text);
              yield { type: 'text-delta', text };
            }
            break;
          }
          case 'tool-call': {
            const id = (p.toolCallId as string) ?? crypto.randomUUID();
            const name = (p.toolName as string) ?? 'unknown_tool';
            const args =
              (p.input as Record<string, unknown>) ?? (p.args as Record<string, unknown>) ?? {};
            callStartedAt.set(id, Date.now());
            state.emitted = true;
            state.calledTool = true;
            recorder.call(id, name, args);
            yield { type: 'tool-call', id, name, args };
            break;
          }
          case 'tool-result': {
            const id = (p.toolCallId as string) ?? 'unknown';
            const name = (p.toolName as string) ?? 'unknown_tool';
            const output = (p.output as unknown) ?? (p.result as unknown);
            const startedAt = callStartedAt.get(id);
            state.textSinceTools = '';
            recorder.result(id, name, output, false);
            yield {
              type: 'tool-result',
              id,
              name,
              result: output,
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
            state.textSinceTools = '';
            recorder.result(id, name, errorResult, true);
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
            if (stalled) break;
            if (canFallback && isTransientModelError(p.error)) {
              if (!state.emitted) throw new TransientBeforeOutput(p.error);
              // Overloaded mid-answer: keep what's done and let the backup finish the turn.
              throw new ModelStalled(recorder.messages());
            }
            yield {
              type: 'error',
              message: String(
                (p.error as Error | undefined)?.message ?? p.error ?? 'unknown error',
              ),
            };
            return undefined;
          }
          default:
            break;
        }
      }
    } catch (err) {
      if (!stalled) throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (stalled) throw new ModelStalled(recorder.messages());
    return await result.responseMessages;
  }

  return {
    getTranscript: () => [...transcript],

    exportState: () => ({ transcript: [...transcript] }),

    recordExchange: (user: string, assistant: string) => {
      // An empty transcript is seeded from the agent's text history on the next turn, which
      // already holds this exchange.
      if (transcript.length === 0) return;
      transcript.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
      trimTranscript(transcript);
    },

    importState: (state: unknown) => {
      const t = (state as { transcript?: unknown } | null)?.transcript;
      if (!isModelMessageArray(t)) return;
      transcript.length = 0;
      transcript.push(...t);
      trimTranscript(transcript);
    },

    async *run(ctx: TurnModelContext): AsyncIterable<AgentEvent> {
      // Seed from the agent's text history the first time (normally just the
      // first user message); afterwards append only the new user message.
      if (transcript.length === 0) {
        for (const m of ctx.messages) transcript.push({ role: m.role, content: m.content });
      } else {
        const last = ctx.messages[ctx.messages.length - 1];
        if (last?.role === 'user') transcript.push({ role: 'user', content: last.content });
      }

      const state: TurnState = { emitted: false, textSinceTools: '', calledTool: false };
      let active = model;
      try {
        let response: ModelMessage[] | undefined;
        for (let i = 0; i < models.length; i++) {
          active = models[i]!;
          const hasNext = i < models.length - 1;
          try {
            response = yield* streamOnce(ctx, active, hasNext, state);
            break;
          } catch (err) {
            if (err instanceof TransientBeforeOutput && hasNext) continue;
            if (err instanceof ModelStalled && hasNext) {
              // Keep what already happened (tool calls + results) and let the backup carry on.
              transcript.push(...err.partial);
              continue;
            }
            if (err instanceof ModelStalled) {
              transcript.push(...err.partial);
              throw new Error('The model stopped responding (timeout).');
            }
            throw err instanceof TransientBeforeOutput ? err.original : err;
          }
        }
        if (response) {
          // Keep the whole turn (assistant text, tool calls, tool results) for the next turn.
          transcript.push(...response);
          // The step limit can end a turn straight after tool results: make sure the user gets a reply.
          if (state.calledTool && !state.textSinceTools.trim()) {
            try {
              const closing = yield* streamOnce(ctx, active, false, state, { toolsOff: true });
              if (closing) transcript.push(...closing);
            } catch (err) {
              if (!(err instanceof ModelStalled)) throw err;
              throw new Error('The model stopped responding (timeout).');
            }
          }
        }
      } catch (err) {
        yield { type: 'error', message: err instanceof Error ? err.message : String(err) };
      }
      compactTranscript(transcript);
      trimTranscript(transcript);
      yield { type: 'done' };
    },
  };
}

class TransientBeforeOutput extends Error {
  constructor(readonly original: unknown) {
    super('transient model error before any output');
  }
}
