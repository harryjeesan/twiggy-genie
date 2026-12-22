import type { NextRequest } from 'next/server';
import {
  getOrCreateSession,
  loadChatState,
  saveChatState,
  DEFAULT_DEMO_PROFILE,
  SESSION_COOKIE,
  type ResolvedSession,
} from '@/lib/genie-session';
import { jsonResponse } from '@/lib/http';
import { clientIp, takeChatSlot } from '@/lib/rate-limit';
import type { UserProfile } from '@twiggy/agent';

export const runtime = 'nodejs';
/** A turn can take several model and tool calls. */
export const maxDuration = 120;

const MAX_MESSAGE_CHARS = 2000;

/**
 * What the browser may see when a turn fails. Raw errors stay in the server log: they can carry
 * stack details, internal URLs and the model provider's name, which Genie keeps confidential.
 */
function publicErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /high demand|overloaded|unavailable|stopped responding|timeout|\b(?:429|503)\b|rate.?limit|quota/i.test(
      raw,
    )
  ) {
    return 'Genie is busy right now. Please try again in a minute.';
  }
  return 'Something went wrong on our side. Please try again.';
}

interface ChatRequestBody {
  message: string;
  profile?: Partial<UserProfile>;
}

export async function POST(request: NextRequest) {
  let body: ChatRequestBody;
  try {
    body = (await request.json()) as ChatRequestBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  if (!body.message || typeof body.message !== 'string') {
    return jsonResponse({ error: 'message is required' }, { status: 400 });
  }
  if (body.message.length > MAX_MESSAGE_CHARS) {
    return jsonResponse(
      { error: `Please keep messages under ${MAX_MESSAGE_CHARS} characters.` },
      { status: 400 },
    );
  }
  const retryAfter = takeChatSlot(clientIp(request.headers));
  if (retryAfter > 0) {
    return jsonResponse(
      { error: 'Too many messages. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  let resolved: ResolvedSession;
  try {
    const profile: UserProfile = { ...DEFAULT_DEMO_PROFILE, ...body.profile };
    resolved = await getOrCreateSession(request.cookies.get(SESSION_COOKIE)?.value, profile);
  } catch (err) {
    console.error('[api/chat] failed to create session:', err);
    return jsonResponse(
      { error: 'Could not start a chat session. Please try again.' },
      { status: 500 },
    );
  }

  const { entry } = resolved;
  const { agent } = entry;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (event: unknown) =>
        controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      try {
        await loadChatState(entry);
        for await (const event of agent.sendMessage(body.message)) {
          if (event.type === 'error') {
            console.error('[api/chat] agent error:', event.message);
            send({ type: 'error', message: publicErrorMessage(event.message) });
          } else {
            send(event);
          }
        }
      } catch (err) {
        console.error('[api/chat] turn failed:', err);
        send({ type: 'error', message: publicErrorMessage(err) });
      } finally {
        await saveChatState(entry);
        controller.close();
      }
    },
  });

  // NOTE: a plain `Response` (not `NextResponse`) is used deliberately here.
  // Constructing `new NextResponse(stream, ...)` after an awaited import of
  // @twiggy/agent produced an object that passed every structural check
  // (correct status, correct body) but failed Next's internal
  // `instanceof Response` guard on this Next 16/Turbopack build -- a
  // dual-module-instance issue triggered by awaiting across the chunk
  // boundary before constructing the response. A plain `Response`, using
  // the Node runtime's own global `Response`/`Headers`, sidesteps it.
  const headers = new Headers({
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (resolved.setCookie) headers.append('Set-Cookie', resolved.setCookie);
  return new Response(stream, { headers });
}
