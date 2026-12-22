/**
 * Best-effort per-IP limit for Genie chat turns (each one can cost a model
 * call). In memory, so per instance: on serverless it bounds bursts rather
 * than giving a global guarantee. The hard per-conversation cap lives in the
 * agent (`GENIE_MAX_USER_MESSAGES`) and survives instances via the stored state.
 */
import 'server-only';

const WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;

const shared = globalThis as typeof globalThis & { __genieChatHits?: Map<string, number[]> };
const hits: Map<string, number[]> = (shared.__genieChatHits ??= new Map());

function limitPerMinute(): number {
  const n = Number(process.env.GENIE_CHAT_PER_MINUTE ?? '20');
  return Number.isFinite(n) && n > 0 ? n : 20;
}

/** The client IP as the platform reports it (first `x-forwarded-for` hop, else `x-real-ip`). */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown';
}

/** Records a hit; returns seconds to wait when over the limit, else 0. */
export function takeChatSlot(ip: string, now = Date.now()): number {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= limitPerMinute()) {
    hits.set(ip, recent);
    return Math.max(1, Math.ceil((WINDOW_MS - (now - recent[0]!)) / 1000));
  }
  recent.push(now);
  hits.delete(ip); // re-insert so Map order tracks recency
  hits.set(ip, recent);
  if (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value!);
  return 0;
}
