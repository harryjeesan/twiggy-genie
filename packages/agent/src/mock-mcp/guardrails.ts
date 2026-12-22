/**
 * MOCK-ONLY guardrails for the in-process mock MCP server (`./server.ts`),
 * which is still Genie's default when no real server is configured, and
 * what the agent unit/e2e tests run against.
 *
 * NOT the source of truth: the real rules live in `packages/domain`
 * (`@twiggy/domain`) and run server-side for REST, MCP and Genie alike.
 *
 * Why this is not just `import ... from '@twiggy/domain'` (audit L3): the
 * domain package works in paise on its own repository types and returns
 * structured `GuardrailResult`s, while this mock works on raw `data/`
 * fixtures in rupees; @twiggy/agent also doesn't depend on @twiggy/domain
 * yet, and adding the dependency means a lockfile change owned by the
 * integrator. Known drift to keep in mind: this mock checks diet before
 * quantity, and the open-hours check uses a fixed +05:30 offset. If the two
 * disagree, the real server wins; `test/real-server.e2e.test.ts` and
 * `test/llm-turn-model.e2e.test.ts` run the same flows against it when it is
 * reachable. The agent's own confirmation gate
 * (`policy/confirmation-gate.ts`) is real and is not part of this mock.
 */
import type { Diet } from '../types';
import type { RawDish } from './fixtures';

const DIET_LADDER: Record<Diet, Array<RawDish['veg_type'] | 'jain'>> = {
  jain: ['veg'],
  veg: ['veg'],
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
};

export function isDietSafe(dish: RawDish, diet: Diet): boolean {
  if (diet === 'jain') return dish.jain_friendly;
  return DIET_LADDER[diet].includes(dish.veg_type);
}

export function allergenConflict(dish: RawDish, allergens: string[]): string | undefined {
  if (allergens.length === 0) return undefined;
  return dish.allergens.find((a) => allergens.includes(a));
}

export function isDishSafeForProfile(
  dish: RawDish,
  profile: { diet: Diet; allergens: string[] },
): { safe: boolean; reason?: string } {
  if (!isDietSafe(dish, profile.diet)) {
    return { safe: false, reason: `not compatible with ${profile.diet} diet` };
  }
  const conflict = allergenConflict(dish, profile.allergens);
  if (conflict) {
    return { safe: false, reason: `contains ${conflict}, an allergen you flagged` };
  }
  return { safe: true };
}

export const HIGH_VALUE_THRESHOLD_RUPEES = 2000;
export const MAX_QUANTITY_PER_ITEM = 20;
export const PREVIEW_EXPIRY_MS = 5 * 60 * 1000;

export function isRestaurantOpenNow(
  openHours: string,
  isOpenFlag: boolean,
  now: Date = new Date(),
): boolean {
  if (!isOpenFlag) return false;
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours);
  if (!match) return isOpenFlag;
  const [, h1, m1, h2, m2] = match.map(Number) as unknown as [
    never,
    number,
    number,
    number,
    number,
  ];
  // IST (Asia/Kolkata, UTC+5:30) minute-of-day, fixture-level approximation.
  const istMinutes = (((now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440) + 1440) % 1440;
  const openMin = h1 * 60 + m1;
  const closeMin = h2 * 60 + m2;
  if (closeMin > openMin) {
    return istMinutes >= openMin && istMinutes < closeMin;
  }
  // Crosses midnight, e.g. 18:00-02:00.
  return istMinutes >= openMin || istMinutes < closeMin;
}

/** Haversine distance in km. */
function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const ROAD_FACTOR = 1.3;
const AVG_SPEED_KMH = 20;
const HANDOFF_MINUTES = 5;

/** ETA formula from docs/PLAN.md: max prep time in cart + travel time. */
export function etaMinutes(
  maxPrepMinutes: number,
  restaurant: { lat: number; lng: number },
  userLocation: { lat: number; lng: number },
): number {
  const distanceKm = haversineKm(
    restaurant.lat,
    restaurant.lng,
    userLocation.lat,
    userLocation.lng,
  );
  const travelMinutes = ((distanceKm * ROAD_FACTOR) / AVG_SPEED_KMH) * 60 + HANDOFF_MINUTES;
  return Math.round(maxPrepMinutes + travelMinutes);
}
