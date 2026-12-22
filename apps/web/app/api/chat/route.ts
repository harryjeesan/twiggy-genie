import type { NextRequest } from 'next/server';
import {
  getOrCreateSession,
  DEFAULT_DEMO_PROFILE,
  SESSION_COOKIE,
  type ResolvedSession,
} from '@/lib/genie-session';
import { jsonResponse } from '@/lib/http';
import type { UserProfile } from '@twiggy/agent';

export const runtime = 'nodejs';

interface ChatRequestBody {
  message: string;
  profile?: Partial<UserProfile>;
}

export async function POST(request: NextRequest) {
  const body = (await request.json()) as ChatRequestBody;
  if (!body.message || typeof body.message !== 'string') {
    return jsonResponse({ error: 'message is required' }, { status: 400 });
  }

  let resolved: ResolvedSession;
  try {
    const profile: UserProfile = { ...DEFAULT_DEMO_PROFILE, ...body.profile };
    resolved = await getOrCreateSession(request.cookies.get(SESSION_COOKIE)?.value, profile);
  } catch (err) {
    console.error('[api/chat] failed to create session:', err);
    return jsonResponse(
      {
        error: 'failed to create session',
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  }

  const { agent } = resolved.entry;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      try {
        for await (const event of agent.sendMessage(body.message)) {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        }
      } catch (err) {
        controller.enqueue(
          encoder.encode(
            JSON.stringify({
              type: 'error',
              message: err instanceof Error ? err.message : String(err),
            }) + '\n',
          ),
        );
      } finally {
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
