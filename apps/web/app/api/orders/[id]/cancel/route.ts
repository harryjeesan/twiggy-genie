import type { NextRequest } from 'next/server';
import {
  getExistingSession,
  loadChatState,
  saveChatState,
  SESSION_COOKIE,
} from '@/lib/genie-session';
import { cancelledNote } from '@twiggy/agent';
import { jsonResponse } from '@/lib/http';
import { clientIp, takeChatSlot } from '@/lib/rate-limit';

export const runtime = 'nodejs';

/**
 * The order tracker's Cancel button. The button (with its "Yes, cancel" step) is the user's
 * confirmation; the server's cancel_order still refuses once the order is out for delivery,
 * and only the session's own orders can be cancelled.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  if (!/^[\w-]{1,128}$/.test(orderId)) {
    return jsonResponse({ error: 'Unknown order.' }, { status: 400 });
  }
  const retryAfter = takeChatSlot(clientIp(request.headers));
  if (retryAfter > 0) {
    return jsonResponse(
      { error: 'Too many requests. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }
  const entry = await getExistingSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!entry) return jsonResponse({ error: 'No session.' }, { status: 404 });

  try {
    await loadChatState(entry);
    const result = await entry.agent.cancelOrder(orderId);
    await saveChatState(entry);
    if (result.isError) {
      const message =
        typeof result.data.message === 'string'
          ? result.data.message
          : 'This order can no longer be cancelled.';
      return jsonResponse({ error: message, code: result.data.code }, { status: 409 });
    }
    return jsonResponse({ ...result.data, chat_note: cancelledNote(orderId) });
  } catch (err) {
    console.error('[api/orders/cancel] failed:', err);
    return jsonResponse(
      { error: 'Something went wrong on our side. Please try again.' },
      { status: 500 },
    );
  }
}
