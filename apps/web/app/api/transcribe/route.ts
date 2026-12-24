import type { NextRequest } from 'next/server';
import {
  MAX_AUDIO_BYTES,
  normalizeAudioType,
  transcribeAudio,
  TranscriptionUnavailableError,
} from '@twiggy/agent';
import { jsonResponse } from '@/lib/http';
import { clientIp, takeChatSlot } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * The mic button: the browser posts a short recorded clip (raw body, audio/* content type) and
 * gets back `{ text }` to put in the message box. Shares the chat's per-IP rate limit. Errors
 * never name the model or provider.
 */
export async function POST(request: NextRequest) {
  const mediaType = normalizeAudioType(request.headers.get('content-type'));
  if (!mediaType) {
    return jsonResponse({ error: 'Send the recording as audio.' }, { status: 415 });
  }
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_AUDIO_BYTES) {
    return jsonResponse(
      { error: 'That recording is too long. Keep it under a minute.' },
      { status: 413 },
    );
  }
  const retryAfter = takeChatSlot(clientIp(request.headers));
  if (retryAfter > 0) {
    return jsonResponse(
      { error: 'Too many messages. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  const audio = new Uint8Array(await request.arrayBuffer());
  if (audio.byteLength === 0) {
    return jsonResponse({ error: "Didn't catch that. Please try again." }, { status: 400 });
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    return jsonResponse(
      { error: 'That recording is too long. Keep it under a minute.' },
      { status: 413 },
    );
  }

  try {
    const text = await transcribeAudio(audio, mediaType);
    return jsonResponse({ text: text.slice(0, 2000) });
  } catch (err) {
    if (err instanceof TranscriptionUnavailableError) {
      return jsonResponse({ error: err.message }, { status: 503 });
    }
    console.error('[api/transcribe] failed:', err);
    return jsonResponse(
      { error: "Couldn't turn that into text right now. Please try again or type it." },
      { status: 502 },
    );
  }
}
