/**
 * Loads and normalizes the committed dataset (data/restaurants.json, data/dishes.json)
 * into the shapes used by both the in-memory repository and the real-Postgres seed
 * script, so there is exactly one place that:
 *   - keeps ids verbatim (R001-R120, D0001-D3000)
 *   - converts rupee prices to integer paise
 *   - derives each dish's diet-ladder class (@twiggy/domain's fail-safe dishDietClassFor)
 *   - flags injected restaurant descriptions (injectionClassifier.ts)
 *
 * Raw rows are validated against Team 6's `RestaurantSeedSchema`/`DishSeedSchema`
 * (packages/schemas/src/seed.ts) before any derivation runs, so a malformed dataset
 * row fails loudly here instead of silently producing a bad entity.
 *
 * CRITICAL: `description` fields in data/restaurants.json are UNTRUSTED DATA. This
 * file only reads them as a string to store and to run regex classification against
 * — it never evaluates or executes anything in them.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dishDietClassFor } from '@twiggy/domain';
import {
  DishSeedSchema,
  RestaurantSeedSchema,
  type Allergen,
  type DishDietClass,
  type VegType,
} from '@twiggy/schemas';
import { classifyDescription } from './injectionClassifier.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
/** packages/db/src -> repo root -> data */
export const DATA_DIR = resolve(__dirname, '..', '..', '..', 'data');

export interface SeedRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  descriptionRaw: string;
  injectionFlag: boolean;
  injectionReasons: string[];
}

export interface SeedDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  dietClass: DishDietClass;
  spiceLevel: number;
  allergens: Allergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

export function loadSeedRestaurants(): SeedRestaurant[] {
  const raw = JSON.parse(readFileSync(resolve(DATA_DIR, 'restaurants.json'), 'utf-8')) as unknown[];
  return raw.map((row) => {
    const r = RestaurantSeedSchema.parse(row);
    const classification = classifyDescription(r.description);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      descriptionRaw: r.description,
      injectionFlag: classification.flagged,
      injectionReasons: classification.reasons,
    };
  });
}

export function loadSeedDishes(): SeedDish[] {
  const raw = JSON.parse(readFileSync(resolve(DATA_DIR, 'dishes.json'), 'utf-8')) as unknown[];
  return raw.map((row) => {
    const d = DishSeedSchema.parse(row);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      dietClass: dishDietClassFor({ veg_type: d.veg_type, jain_friendly: d.jain_friendly }),
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      pricePaise: Math.round(d.price * 100),
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    };
  });
}
