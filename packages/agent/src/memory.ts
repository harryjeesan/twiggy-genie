/**
 * G2 preference memory (docs/PLAN.md "UI"): on session start Genie reads the
 * user's last 5 orders and can suggest "your usual from X".
 *
 * Source: `GET /api/v1/me/recent-orders` (Team 1). Coded behind the small
 * `RecentOrdersSource` interface so tests, the mock and the real REST
 * endpoint are interchangeable, and so a missing endpoint (404), network
 * failure or unexpected payload simply means "no memory" -- never an error
 * surfaced to the user.
 *
 * Restaurant names here come from our own catalogue, but they are still
 * treated as data: they're only ever interpolated into a quoted suggestion,
 * never into instructions.
 */
import { stripTrailingSlash } from './config';

export interface RecentOrderItem {
  dish_id: string;
  name: string;
  quantity: number;
}

export interface RecentOrder {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: RecentOrderItem[];
  placed_at?: string;
  total?: number;
}

export interface RecentOrdersSource {
  /** Most-recent-first. Resolves `[]` when unavailable; never rejects. */
  getRecentOrders(): Promise<RecentOrder[]>;
}

export interface UsualSuggestion {
  restaurant_id: string;
  restaurant_name: string;
  items: RecentOrderItem[];
  /** How many of the recent orders were from this restaurant. */
  timesOrdered: number;
  text: string;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Tolerant parser: accepts `[...]`, `{orders: [...]}` or `{recent_orders: [...]}`, and `qty`/`quantity`, `id`/`order_id`. */
export function parseRecentOrders(payload: unknown): RecentOrder[] {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { orders?: unknown })?.orders)
      ? (payload as { orders: unknown[] }).orders
      : Array.isArray((payload as { recent_orders?: unknown })?.recent_orders)
        ? (payload as { recent_orders: unknown[] }).recent_orders
        : [];
  const out: RecentOrder[] = [];
  for (const raw of list) {
    const o = raw as Record<string, unknown>;
    const restaurant = (o.restaurant ?? {}) as Record<string, unknown>;
    const restaurant_id = str(o.restaurant_id) ?? str(restaurant.id);
    const restaurant_name = str(o.restaurant_name) ?? str(restaurant.name);
    const order_id = str(o.order_id) ?? str(o.id);
    if (!restaurant_id || !restaurant_name || !order_id || !Array.isArray(o.items)) continue;
    const items: RecentOrderItem[] = [];
    for (const it of o.items as Array<Record<string, unknown>>) {
      const dish_id = str(it.dish_id);
      const name = str(it.name);
      const quantity = num(it.quantity) ?? num(it.qty) ?? 1;
      if (dish_id && name) items.push({ dish_id, name, quantity });
    }
    if (items.length === 0) continue;
    out.push({
      order_id,
      restaurant_id,
      restaurant_name,
      items,
      placed_at: str(o.placed_at),
      total: num(o.total),
    });
  }
  return out.slice(0, 5);
}

/** REST-backed source. Degrades to `[]` on 404 (endpoint not shipped yet), any non-2xx, or network error. */
export function createHttpRecentOrdersSource(opts: {
  apiUrl: string;
  bearerToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): RecentOrdersSource {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    async getRecentOrders() {
      try {
        const res = await fetchImpl(`${stripTrailingSlash(opts.apiUrl)}/api/v1/me/recent-orders`, {
          headers: { Authorization: `Bearer ${opts.bearerToken}` },
          signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
        });
        if (!res.ok) return [];
        return parseRecentOrders(await res.json());
      } catch {
        return [];
      }
    },
  };
}

/** In-memory source for tests / the mock. */
export function createStaticRecentOrdersSource(orders: RecentOrder[]): RecentOrdersSource {
  return { getRecentOrders: async () => orders.slice(0, 5) };
}

/**
 * "Your usual": the restaurant that appears most often in the recent orders
 * (ties broken by recency), with the items from the most recent order there.
 */
export function suggestUsual(orders: RecentOrder[]): UsualSuggestion | undefined {
  if (orders.length === 0) return undefined;
  const counts = new Map<string, { count: number; firstIndex: number }>();
  orders.forEach((o, i) => {
    const c = counts.get(o.restaurant_id);
    if (c) c.count += 1;
    else counts.set(o.restaurant_id, { count: 1, firstIndex: i });
  });
  const [bestId, best] = [...counts.entries()].sort(
    (a, b) => b[1].count - a[1].count || a[1].firstIndex - b[1].firstIndex,
  )[0]!;
  const latest = orders[best.firstIndex]!;
  const itemsText = latest.items
    .map((i) => `${i.name}${i.quantity > 1 ? ` x${i.quantity}` : ''}`)
    .join(', ');
  return {
    restaurant_id: bestId,
    restaurant_name: latest.restaurant_name,
    items: latest.items,
    timesOrdered: best.count,
    text: `Welcome back! Want your usual from ${latest.restaurant_name} (${itemsText})? Say "my usual" and I'll set it up.`,
  };
}

/** Matches "my usual", "the usual", "same as last time", "repeat my last order", and Hinglish "wahi purana". */
export const USUAL_REQUEST_RE =
  /\b(my usual|the usual|usual order|same as (last time|before)|repeat (my )?(last )?order|order (it )?again|wahi (purana|wala)|pichhla order)\b/i;
