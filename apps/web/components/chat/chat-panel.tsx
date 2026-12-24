'use client';

import Link from 'next/link';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ToolTrace, type TraceEntry } from '@/components/chat/tool-trace';
import { MicButton } from '@/components/chat/mic-button';
import { cn } from '@/lib/utils';
import type { AgentEvent, PreviewOrderOutput } from '@twiggy/agent';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  trace: TraceEntry[];
  meta: Array<{ kind: string; detail?: string }>;
}

/**
 * The agent already emits parsed tool data (packages/agent normalizes MCP
 * results), but stay robust if a raw MCP `CallToolResult` envelope ever
 * slips through: prefer `structuredContent`, else the JSON text block.
 */
function toolData(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const r = result as { structuredContent?: unknown; content?: unknown };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(r.content)) {
    const text = (r.content as Array<{ type?: string; text?: string }>).find(
      (c) => c.type === 'text',
    )?.text;
    try {
      return text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }
  return result as Record<string, unknown>;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

const META_LABEL: Record<string, string> = {
  'clarifying-question': 'Asking a clarifying question',
  assumption: 'Assumption',
  'gate-blocked': 'Blocked by confirmation gate',
  'high-value-ack-needed': 'Needs a second confirmation (over ₹2,000)',
};

/** Starter prompts on the empty chat; tapping one sends it like a typed message. */
const SUGGESTIONS = ['Something spicy under ₹400', 'A light veg dinner', 'South Indian breakfast'];

export interface ChatPanelHandle {
  send: (text: string) => Promise<void>;
  /** Shows a message from Genie that didn't come from a chat turn (e.g. the Cancel button). */
  addAssistantNote: (text: string) => void;
}

export const ChatPanel = forwardRef<
  ChatPanelHandle,
  {
    onCartMightHaveChanged: () => void;
    onPreview: (preview: PreviewOrderOutput | null) => void;
    onOrderPlaced: (orderId: string) => void;
    /** The first "yes" on an order over ₹2,000 was answered with "confirm again". */
    onHighValueAckNeeded?: () => void;
    /** Genie started or finished answering. */
    onBusyChange?: (busy: boolean) => void;
    /** Shows the guest note under the message box. */
    guest?: boolean;
  }
>(function ChatPanel(
  { onCartMightHaveChanged, onPreview, onOrderPlaced, onHighValueAckNeeded, onBusyChange, guest },
  ref,
) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: "Hi, I'm Twiggy Genie. Tell me what you're in the mood for -- a cuisine, a budget, how spicy -- and I'll find something that fits your diet and allergens.",
      trace: [],
      meta: [],
    },
  ]);
  const [input, setInput] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // G2 memory: offer "your usual from X" once, on session start.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/greeting')
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { suggestion?: string | null } | null) => {
        if (cancelled || !body?.suggestion) return;
        setMessages((prev) =>
          prev.some((m) => m.id === 'usual')
            ? prev
            : [
                ...prev,
                { id: 'usual', role: 'assistant', text: body.suggestion!, trace: [], meta: [] },
              ],
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  const endRef = useRef<HTMLDivElement>(null);

  function addAssistantNote(text: string) {
    setMessages((prev) => [
      ...prev,
      { id: randomId(), role: 'assistant', text, trace: [], meta: [] },
    ]);
  }

  useImperativeHandle(ref, () => ({ send, addAssistantNote }), [busy]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setInput('');
    const userMsg: ChatMessage = { id: randomId(), role: 'user', text, trace: [], meta: [] };
    const assistantId = randomId();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      trace: [],
      meta: [],
    };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    function updateAssistant(fn: (m: ChatMessage) => ChatMessage) {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));
    }

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        updateAssistant((m) => ({
          ...m,
          text: data.error ?? 'Something went wrong on our side. Please try again.',
        }));
        return;
      }
      if (!res.body) throw new Error('no response body');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sawCartTool = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as AgentEvent;
          handleEvent(event);
        }
      }
      if (buffer.trim()) handleEvent(JSON.parse(buffer) as AgentEvent);

      function handleEvent(event: AgentEvent) {
        if (event.type === 'text-delta') {
          updateAssistant((m) => ({ ...m, text: m.text + event.text }));
        } else if (event.type === 'tool-call') {
          updateAssistant((m) => ({
            ...m,
            trace: [
              ...m.trace,
              { id: event.id, name: event.name, args: event.args, pending: true },
            ],
          }));
        } else if (event.type === 'tool-result') {
          updateAssistant((m) => ({
            ...m,
            trace: m.trace.map((t) =>
              t.id === event.id
                ? {
                    ...t,
                    result: event.result,
                    isError: event.isError,
                    latencyMs: event.latencyMs,
                    pending: false,
                  }
                : t,
            ),
          }));
          if (['add_to_cart', 'view_cart', 'remove_from_cart', 'clear_cart'].includes(event.name))
            sawCartTool = true;
          const data = toolData(event.result);
          if (event.name === 'preview_order' && !event.isError && data?.confirmation_id) {
            onPreview(data as unknown as PreviewOrderOutput);
          }
          if (
            event.name === 'place_order' &&
            !event.isError &&
            typeof data?.order_id === 'string'
          ) {
            onPreview(null);
            onOrderPlaced(data.order_id);
            sawCartTool = true;
          }
        } else if (event.type === 'meta') {
          if (event.kind === 'high-value-ack-needed') onHighValueAckNeeded?.();
          updateAssistant((m) => ({
            ...m,
            meta: [...m.meta, { kind: event.kind, detail: event.detail }],
          }));
        } else if (event.type === 'error') {
          updateAssistant((m) => ({ ...m, text: m.text + `\n\n[error: ${event.message}]` }));
        }
      }

      if (sawCartTool) onCartMightHaveChanged();
    } catch (err) {
      updateAssistant((m) => ({
        ...m,
        text: m.text || `Something went wrong: ${err instanceof Error ? err.message : String(err)}`,
      }));
    } finally {
      setBusy(false);
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  }

  // Until something happens (a message, a note), show the welcome screen instead of a list.
  const isFresh = messages.every((m) => m.id === 'welcome' || m.id === 'usual');
  const usual = messages.find((m) => m.id === 'usual');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {isFresh ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-10 text-center">
          <h2 className="text-4xl font-bold tracking-tight sm:text-5xl">
            Hi, I&apos;m Twiggy Genie.
          </h2>
          <p className="max-w-xl text-base text-foreground/80 sm:text-lg">
            Tell me what you&apos;re in the mood for: a cuisine, a budget, how spicy.{' '}
            <br className="hidden sm:block" />
            I&apos;ll find something that fits your diet and allergens.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                disabled={busy}
                onClick={() => void send(s)}
                className="rounded-full border border-white/15 bg-white/[0.06] px-5 py-2.5 text-sm font-medium backdrop-blur transition-colors hover:border-primary/60 hover:bg-primary/15 disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
          {usual && (
            <p className="max-w-xl rounded-2xl border border-primary/30 bg-primary/10 px-4 py-3 text-sm">
              {usual.text}
            </p>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
          {messages.map((m) => (
            <div
              key={m.id}
              className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={cn(
                  'min-w-0 max-w-[85%] rounded-2xl px-4 py-2.5 text-sm [overflow-wrap:anywhere]',
                  m.role === 'user'
                    ? 'bg-primary text-primary-foreground shadow-lg shadow-primary/20'
                    : 'border border-white/10 bg-white/[0.08] text-foreground',
                )}
              >
                {m.meta.length > 0 && (
                  <div className="mb-1 flex flex-wrap gap-1">
                    {m.meta.map((meta, i) => (
                      <Badge
                        key={i}
                        variant={meta.kind === 'gate-blocked' ? 'destructive' : 'default'}
                      >
                        {META_LABEL[meta.kind] ?? meta.kind}
                      </Badge>
                    ))}
                  </div>
                )}
                <p className="whitespace-pre-wrap">
                  {m.text || (m.role === 'assistant' ? '…' : '')}
                </p>
                {m.role === 'assistant' && <ToolTrace entries={m.trace} />}
              </div>
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}
      <div className="px-4 pb-4 sm:px-5 sm:pb-5">
        {voiceError && (
          <p role="status" className="mb-2 px-2 text-xs text-destructive">
            {voiceError}
          </p>
        )}
        <form
          className="flex items-center gap-2 rounded-2xl border border-white/15 bg-black/35 p-2 backdrop-blur focus-within:border-primary/50"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <input
            className="min-w-0 flex-1 bg-transparent px-3 py-2 text-base outline-none placeholder:text-foreground/60"
            placeholder="order me something spicy under ₹400..."
            aria-label="Message Genie"
            maxLength={2000}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
          />
          <MicButton
            disabled={busy}
            className="h-11 w-11 rounded-xl px-0"
            onTranscript={(text) => {
              setVoiceError(null);
              setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text).slice(0, 2000));
            }}
            onError={setVoiceError}
          />
          <Button
            type="submit"
            className="h-11 rounded-xl px-6 text-base"
            disabled={busy || !input.trim()}
          >
            Send
          </Button>
        </form>
        <p className="mt-3 text-center text-xs text-foreground/75">
          {guest && (
            <>
              You&apos;re chatting as a <span className="font-semibold text-foreground">Guest</span>{' '}
              with a demo profile (veg, no peanuts, Bengaluru, ₹500).{' '}
              <Link href="/signup" className="font-medium text-primary hover:underline">
                Sign up to save your profile and orders.
              </Link>{' '}
            </>
          )}
          Every MCP call is shown here.
        </p>
      </div>
    </div>
  );
});
