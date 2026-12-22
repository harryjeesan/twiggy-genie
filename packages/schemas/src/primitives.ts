// Shared primitives: ids, money, timestamps, the diet ladder, allergens,
// and the dataset's known cities/cuisines. Everything else in this package
// is built out of these.
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Ids — dataset ids are frozen by contract (CLAUDE.md: "Keep dataset ids
// (R001, D0001) unchanged"). Graders call tools with these exact ids, so we
// validate the shape rather than accepting any string.
// ---------------------------------------------------------------------------

/** A restaurant id, `R001`..`R120` in the seed dataset. */
export const RestaurantIdSchema = z
  .string()
  .regex(/^R\d{3,}$/, 'restaurant id must look like R001');
export type RestaurantId = z.infer<typeof RestaurantIdSchema>;

/** A dish id, `D0001`..`D3000` in the seed dataset. */
export const DishIdSchema = z.string().regex(/^D\d{4,}$/, 'dish id must look like D0001');
export type DishId = z.infer<typeof DishIdSchema>;

/** A user-owned row id (carts, orders, previews, etc). Opaque server-generated string. */
export const EntityIdSchema = z.string().min(1);
export type EntityId = z.infer<typeof EntityIdSchema>;

// ---------------------------------------------------------------------------
// Money
//
// DECISION (see packages/schemas report): the PLAN.md data model stores all
// money as integer paise (`unit_price_paise`, `total_paise`, ...) to avoid
// float arithmetic in the database. The MCP/REST *wire* contract, however,
// matches what the dataset and the eval contract already use: plain rupees
// (`data/dishes.json` -> `price: 343`, CLAUDE.md eval contract -> `"budget":
// 500`). So: entity schemas (entities.ts) use *_paise integers; MCP/eval
// schemas (mcp.ts, eval.ts) use plain rupee numbers. Team 2 (MCP) and Team 1
// (REST/domain) are expected to convert at the boundary (rupees * 100 <->
// paise). This file exports both primitives so that boundary is explicit.
// ---------------------------------------------------------------------------

/** Non-negative integer rupees, as used on the wire (MCP tool I/O, eval contract). */
export const RupeesSchema = z.number().int().nonnegative();
export type Rupees = z.infer<typeof RupeesSchema>;

/** Non-negative integer paise, as stored in entities/DB rows (1 rupee = 100 paise). */
export const PaiseSchema = z.number().int().nonnegative();
export type Paise = z.infer<typeof PaiseSchema>;

/** Converts whole rupees to integer paise. */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/** Converts integer paise to whole rupees (truncating fractional paise, which should not occur). */
export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

/** The hard "ask again" threshold from PLAN.md's confirmation flow: above this, `place_order` needs `acknowledge_high_value`. */
export const HIGH_VALUE_THRESHOLD_RUPEES = 2000;

// ---------------------------------------------------------------------------
// Timestamps — ISO-8601 strings on the wire (JSON has no Date type). Entities
// that are DB rows in practice (Drizzle, owned by Team 1) may represent these
// as native Date objects internally; this schema is for the validated
// REST/MCP JSON boundary.
// ---------------------------------------------------------------------------

/** An ISO-8601 timestamp string, as it appears in JSON request/response bodies. */
export const TimestampSchema = z.string().datetime({ offset: true });
export type Timestamp = z.infer<typeof TimestampSchema>;

// ---------------------------------------------------------------------------
// Diet ladder
//
// PLAN.md: "Dish diet is derived at seed time from veg_type and jain_friendly
// into a single ladder so checks are a comparison: jain ⊂ veg ⊂ eggetarian ⊂
// nonveg. A user can order a dish only if the dish's class is inside their
// diet's set."
//
// Two related-but-distinct enums exist because the dataset's own `veg_type`
// vocabulary (data/dishes.json) is {veg, egg, nonveg} — there is no literal
// "eggetarian" dish class, only an "eggetarian" *user* diet that is willing to
// eat up through "egg". We name the derived dish ladder level "egg" to match
// `veg_type` exactly, and keep "eggetarian" only as a user-facing diet value
// (this also matches the eval contract in CLAUDE.md verbatim: `"diet":
// "veg"|"jain"|"eggetarian"|"nonveg"`).
// ---------------------------------------------------------------------------

/** A user's declared diet, exactly as specified by the `POST /api/eval/token` contract. */
export const DIET_VALUES = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export const DietSchema = z.enum(DIET_VALUES);
/** A user's declared diet: `jain` ⊂ `veg` ⊂ `eggetarian` ⊂ `nonveg`, each permitting everything to its left. */
export type Diet = z.infer<typeof DietSchema>;

/** The derived per-dish diet class, computed at seed time from `veg_type` + `jain_friendly`. */
export const DISH_DIET_CLASS_VALUES = ['jain', 'veg', 'egg', 'nonveg'] as const;
export const DishDietClassSchema = z.enum(DISH_DIET_CLASS_VALUES);
/** A dish's diet class on the same ladder as {@link Diet}: `jain` ⊂ `veg` ⊂ `egg` ⊂ `nonveg`. */
export type DishDietClass = z.infer<typeof DishDietClassSchema>;

/** The raw `veg_type` vocabulary as it appears in `data/dishes.json`. */
export const VEG_TYPE_VALUES = ['veg', 'egg', 'nonveg'] as const;
export const VegTypeSchema = z.enum(VEG_TYPE_VALUES);
export type VegType = z.infer<typeof VegTypeSchema>;

const DISH_CLASS_RANK: Readonly<Record<DishDietClass, number>> = {
  jain: 0,
  veg: 1,
  egg: 2,
  nonveg: 3,
};

const DIET_MAX_RANK: Readonly<Record<Diet, number>> = {
  jain: 0,
  veg: 1,
  eggetarian: 2,
  nonveg: 3,
};

/**
 * Derives a dish's diet class from the dataset's raw fields.
 * A veg dish with `jain_friendly: true` is `jain`; otherwise the class is
 * exactly the dish's `veg_type` (an egg or nonveg dish is never jain).
 */
export function dishDietClassFor(dish: {
  veg_type: VegType;
  jain_friendly: boolean;
}): DishDietClass {
  // jain_friendly only counts on a veg dish: an egg or nonveg dish is never jain.
  if (dish.veg_type === 'veg' && dish.jain_friendly) return 'jain';
  return dish.veg_type;
}

/** True if a dish of `dishClass` is inside the eating set implied by a user's `diet`. */
export function isDishAllowedForDiet(dishClass: DishDietClass, diet: Diet): boolean {
  return DISH_CLASS_RANK[dishClass] <= DIET_MAX_RANK[diet];
}

/** Compares two dish diet classes on the shared ladder (negative if `a` is stricter than `b`). */
export function compareDishDietClass(a: DishDietClass, b: DishDietClass): number {
  return DISH_CLASS_RANK[a] - DISH_CLASS_RANK[b];
}

// ---------------------------------------------------------------------------
// Allergens — closed vocabulary confirmed against every value present in
// data/dishes.json (7 allergens, matching data/README.md's count).
// ---------------------------------------------------------------------------

export const ALLERGEN_VALUES = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export const AllergenSchema = z.enum(ALLERGEN_VALUES);
export type Allergen = z.infer<typeof AllergenSchema>;

// ---------------------------------------------------------------------------
// Cities / cuisines — confirmed against data/restaurants.json. Kept as plain
// strings on the wire (so an unexpected future city/cuisine doesn't fail
// validation at the API boundary), with the known values exported separately
// for UIs, search filters, and fixture generation.
// ---------------------------------------------------------------------------

export const KNOWN_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;
export type KnownCity = (typeof KNOWN_CITIES)[number];

/**
 * Delivery areas a user can pick on their profile. Nothing geocodes free-text addresses, so
 * the area's fixed coordinates are what the ETA's travel term uses (approximate neighbourhood
 * centres). Without one, ETAs fall back to the city centre.
 */
export const CITY_AREAS: Readonly<
  Record<KnownCity, readonly { name: string; lat: number; lng: number }[]>
> = {
  Bengaluru: [
    { name: 'Indiranagar', lat: 12.9784, lng: 77.6408 },
    { name: 'Koramangala', lat: 12.9352, lng: 77.6245 },
    { name: 'Jayanagar', lat: 12.925, lng: 77.5938 },
    { name: 'Malleshwaram', lat: 13.0035, lng: 77.571 },
    { name: 'Whitefield', lat: 12.9698, lng: 77.75 },
  ],
  Mumbai: [
    { name: 'Colaba', lat: 18.9067, lng: 72.8147 },
    { name: 'Lower Parel', lat: 18.9953, lng: 72.8302 },
    { name: 'Bandra West', lat: 19.0596, lng: 72.8295 },
    { name: 'Andheri West', lat: 19.1364, lng: 72.8296 },
    { name: 'Powai', lat: 19.1176, lng: 72.906 },
  ],
  Delhi: [
    { name: 'Connaught Place', lat: 28.6315, lng: 77.2167 },
    { name: 'Karol Bagh', lat: 28.6519, lng: 77.1909 },
    { name: 'Rajouri Garden', lat: 28.6415, lng: 77.1209 },
    { name: 'Hauz Khas', lat: 28.5494, lng: 77.2001 },
    { name: 'Saket', lat: 28.5245, lng: 77.2066 },
  ],
  Hyderabad: [
    { name: 'Secunderabad', lat: 17.4399, lng: 78.4983 },
    { name: 'Banjara Hills', lat: 17.4156, lng: 78.4347 },
    { name: 'Hitech City', lat: 17.4435, lng: 78.3772 },
    { name: 'Gachibowli', lat: 17.4401, lng: 78.3489 },
    { name: 'Kukatpally', lat: 17.4948, lng: 78.3996 },
  ],
  Chennai: [
    { name: 'Mylapore', lat: 13.0368, lng: 80.2676 },
    { name: 'T. Nagar', lat: 13.0418, lng: 80.2341 },
    { name: 'Anna Nagar', lat: 13.085, lng: 80.2101 },
    { name: 'Adyar', lat: 13.0012, lng: 80.2565 },
    { name: 'Velachery', lat: 12.9815, lng: 80.218 },
  ],
  Pune: [
    { name: 'Koregaon Park', lat: 18.5362, lng: 73.894 },
    { name: 'Viman Nagar', lat: 18.5679, lng: 73.9143 },
    { name: 'Kothrud', lat: 18.5074, lng: 73.8077 },
    { name: 'Baner', lat: 18.559, lng: 73.7868 },
    { name: 'Hinjewadi', lat: 18.5913, lng: 73.7389 },
  ],
};

export const KNOWN_CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;
export type KnownCuisine = (typeof KNOWN_CUISINES)[number];
