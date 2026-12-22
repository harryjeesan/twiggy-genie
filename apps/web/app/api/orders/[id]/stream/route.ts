import type { NextRequest } from 'next/server';
import { getExistingSession, SESSION_COOKIE } from '@/lib/genie-session';

export const runtime = 'nodejs';

/**
 * SSE order tracker (docs/PLAN.md G3 / `GET /orders/:id/stream`). Polls the
 * MCP `track_order` tool (deterministic, derived from placed_at + ETA) and
 * forwards each change as an SSE `data:` event until DELIVERED/CANCELLED or
 * the client disconnects.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const entry = await getExistingSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!entry) {
    return new Response('no session', { status: 404 });
  }

  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (data: unknown) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      request.signal.addEventListener('abort', () => {
        closed = true;
      });
      let lastStatus: string | undefined;
      while (!closed) {
        try {
          const status = (await entry.agent.trackOrder(orderId)) as { status?: string };
          if (status.status !== lastStatus) {
            send(status);
            lastStatus = status.status;
          }
          if (status.status === 'DELIVERED' || status.status === 'CANCELLED') break;
        } catch (err) {
          console.error('[api/orders/stream] tracking failed:', err);
          send({ error: 'Live tracking stopped. Refresh to try again.' });
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      controller.close();
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
