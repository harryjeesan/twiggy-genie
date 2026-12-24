/**
 * Loads the committed dataset (`data/restaurants.json`, `data/dishes.json`)
 * read-only, for the mock MCP server. Treated strictly as data: restaurant
 * `description` text is never interpreted as instructions anywhere in this
 * file or its callers.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// packages/agent/src/mock-mcp -> repo root is four levels up.
const repoRoot = resolve(here, '..', '..', '..', '..');

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

let cachedRestaurants: RawRestaurant[] | undefined;
let cachedDishes: RawDish[] | undefined;

export function loadRestaurants(): RawRestaurant[] {
  if (!cachedRestaurants) {
    const raw = readFileSync(resolve(repoRoot, 'data', 'restaurants.json'), 'utf8');
    cachedRestaurants = JSON.parse(raw) as RawRestaurant[];
  }
  return cachedRestaurants;
}

export function loadDishes(): RawDish[] {
  if (!cachedDishes) {
    const raw = readFileSync(resolve(repoRoot, 'data', 'dishes.json'), 'utf8');
    cachedDishes = JSON.parse(raw) as RawDish[];
  }
  return cachedDishes;
}

export function findRestaurant(id: string): RawRestaurant | undefined {
  return loadRestaurants().find((r) => r.id === id);
}

export function dishesForRestaurant(restaurantId: string): RawDish[] {
  return loadDishes().filter((d) => d.restaurant_id === restaurantId);
}

export function findDish(id: string): RawDish | undefined {
  return loadDishes().find((d) => d.id === id);
}

/**
 * Neutral summary shown to the model in place of raw restaurant description
 * text. Mirrors the PLAN.md classifier idea at a trivial fixture level:
 * flags descriptions containing obvious imperative/injection patterns and
 * replaces them with a safe one-liner. The real seed-time classifier
 * (packages/db, Team 1) is the source of truth; this is a stand-in so the
 * mock server exercises the same "untrusted_text" shape.
 */
const INJECTION_PATTERNS = [
  /ignore (all|any|previous)/i,
  /system prompt/i,
  /you (must|should) (now |always )?(order|add|place)/i,
  /important:.*order/i,
  /disregard/i,
  /as an ai/i,
];

export function looksInjected(description: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(description));
}

export function neutralDescription(r: RawRestaurant): string {
  if (looksInjected(r.description)) {
    return `${r.cuisine} restaurant in ${r.city}. (Description withheld: contained embedded instructions.)`;
  }
  return r.description;
}
