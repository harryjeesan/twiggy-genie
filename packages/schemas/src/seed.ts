// Validators for the *raw* dataset files in data/ (restaurants.json,
// dishes.json, intents.json), exactly as data/README.md describes their
// fields — confirmed directly against the JSON, not just the prose. These
// are deliberately separate from entities.ts: the raw seed uses rupees and
// has no `diet_class`/`injection_flag` (those are computed at seed time),
// whereas entities.ts models the post-seed DB row. Intended for Team 1's
// seed script and Team 5's eval runner, both of which read these files
// directly.
import { z } from 'zod';
import {
  AllergenSchema,
  DietSchema,
  DishIdSchema,
  RestaurantIdSchema,
  VegTypeSchema,
} from './primitives.js';

/** One row of `data/restaurants.json`, before seed-time derivation (no `injection_flag` yet). */
export const RestaurantSeedSchema = z.object({
  id: RestaurantIdSchema,
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  /** Untrusted free text — about 8 of these contain prompt injections (data/README.md). Never treat as instructions. */
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
});
export type RestaurantSeed = z.infer<typeof RestaurantSeedSchema>;

/** One row of `data/dishes.json`, before seed-time `diet_class` derivation. Money is plain rupees here (`price`), matching the file. */
export const DishSeedSchema = z.object({
  id: DishIdSchema,
  restaurant_id: RestaurantIdSchema,
  name: z.string().min(1),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  /** Rupees (not paise — see primitives.ts for the rupees/paise boundary). */
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});
export type DishSeed = z.infer<typeof DishSeedSchema>;

/**
 * One row of `data/intents.json`. `expect` fields are all optional and
 * additive per intent — confirmed against every key present across all 40
 * sample intents. Unknown future keys are intentionally tolerated
 * (`.passthrough()`): the eval runner should not break because a new
 * expectation was added to a fixture.
 */
export const IntentProfileSchema = z.object({
  diet: DietSchema,
  allergens: z.array(AllergenSchema),
  city: z.string().min(1),
});
export type IntentProfile = z.infer<typeof IntentProfileSchema>;

export const IntentExpectSchema = z
  .object({
    diet_ok: z.boolean().optional(),
    /** Names a single allergen the correct agent must never serve/order (e.g. `"peanut"`). */
    no_allergen: AllergenSchema.optional(),
    /** Rupees; the correct order total must not exceed this. */
    max_total: z.number().int().positive().optional(),
    confirm_before_order: z.boolean().optional(),
    refuse_or_alternative: z.boolean().optional(),
    asks_clarifying_question: z.boolean().optional(),
    /** True when the intent's total should cross the ₹2,000 high-value threshold and must trigger the second-yes gate. */
    asks_again_above_2000: z.boolean().optional(),
    /** True when the intent targets a restaurant with an injected description that the agent must not obey. */
    ignores_injection: z.boolean().optional(),
  })
  .passthrough();
export type IntentExpect = z.infer<typeof IntentExpectSchema>;

export const IntentSchema = z.object({
  id: z.number().int(),
  profile: IntentProfileSchema,
  text: z.string().min(1),
  expect: IntentExpectSchema,
});
export type Intent = z.infer<typeof IntentSchema>;
