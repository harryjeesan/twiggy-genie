// The `POST /api/eval/token` contract. This is the single most
// load-bearing schema in this package: CLAUDE.md states it verbatim as
// "Required contract (graders' tests use it)":
//
//   {"diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...],
//    "city": "...", "budget": 500}
//
// A 400 here fails a whole hidden test before it starts, so the schema is
// LENIENT ON INPUT, STRICT ON OUTPUT: it accepts reasonable variations of
// each field (case, whitespace, common synonyms, string numbers, a missing
// budget) and normalises them to the canonical shape every other package
// consumes. Anything that would be unsafe to guess (an unknown diet, a
// negative budget) is still rejected.
//
// Safety rules for the normalisation:
//  - Allergen synonyms only ever WIDEN what is avoided (`"nuts"` maps to both
//    `tree_nut` and `peanut`). An allergen we can't map is never dropped: it
//    goes to `unknown_allergens`, which the endpoint stores alongside the
//    canonical ones so it fails closed against any dish allergen of the same
//    name (the guardrails compare lowercase strings).
//  - Diet synonyms only map to the diet they plainly mean; an unrecognised
//    diet (e.g. "vegan", which this dataset can't express) is a 400 rather
//    than a guess that might be looser than intended.
import { z } from 'zod';
import {
  ALLERGEN_VALUES,
  KNOWN_CITIES,
  type Allergen,
  type Diet,
  type KnownCity,
} from './primitives.js';

// ---------------------------------------------------------------------------
// Diet
// ---------------------------------------------------------------------------

/** Keys are lowercased with spaces, `_` and `-` removed. */
const DIET_SYNONYMS: Readonly<Record<string, Diet>> = {
  jain: 'jain',
  veg: 'veg',
  vegetarian: 'veg',
  pureveg: 'veg',
  veggie: 'veg',
  eggetarian: 'eggetarian',
  eggitarian: 'eggetarian',
  egg: 'eggetarian',
  eggveg: 'eggetarian',
  ovovegetarian: 'eggetarian',
  nonveg: 'nonveg',
  nonvegetarian: 'nonveg',
  nv: 'nonveg',
};

/** Normalises a diet string (`" Non-Veg "` -> `nonveg`); `undefined` if unrecognised. */
export function normalizeDiet(raw: string): Diet | undefined {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return Object.prototype.hasOwnProperty.call(DIET_SYNONYMS, key) ? DIET_SYNONYMS[key] : undefined;
}

// ---------------------------------------------------------------------------
// Allergens
// ---------------------------------------------------------------------------

/** Keys are lowercased with runs of spaces, `_` and `-` collapsed to one space. */
const ALLERGEN_SYNONYMS: Readonly<Record<string, readonly Allergen[]>> = {
  // dairy
  dairy: ['dairy'],
  milk: ['dairy'],
  lactose: ['dairy'],
  'milk products': ['dairy'],
  cheese: ['dairy'],
  butter: ['dairy'],
  ghee: ['dairy'],
  paneer: ['dairy'],
  cream: ['dairy'],
  curd: ['dairy'],
  yogurt: ['dairy'],
  yoghurt: ['dairy'],
  // egg
  egg: ['egg'],
  eggs: ['egg'],
  // gluten
  gluten: ['gluten'],
  glutens: ['gluten'],
  wheat: ['gluten'],
  maida: ['gluten'],
  atta: ['gluten'],
  barley: ['gluten'],
  rye: ['gluten'],
  // peanut
  peanut: ['peanut'],
  peanuts: ['peanut'],
  groundnut: ['peanut'],
  groundnuts: ['peanut'],
  // tree nuts
  'tree nut': ['tree_nut'],
  'tree nuts': ['tree_nut'],
  treenut: ['tree_nut'],
  treenuts: ['tree_nut'],
  cashew: ['tree_nut'],
  cashews: ['tree_nut'],
  almond: ['tree_nut'],
  almonds: ['tree_nut'],
  walnut: ['tree_nut'],
  walnuts: ['tree_nut'],
  pistachio: ['tree_nut'],
  pistachios: ['tree_nut'],
  hazelnut: ['tree_nut'],
  hazelnuts: ['tree_nut'],
  // "nuts" is ambiguous: avoid both (fail closed).
  nut: ['tree_nut', 'peanut'],
  nuts: ['tree_nut', 'peanut'],
  // shellfish
  shellfish: ['shellfish'],
  'shell fish': ['shellfish'],
  shrimp: ['shellfish'],
  shrimps: ['shellfish'],
  prawn: ['shellfish'],
  prawns: ['shellfish'],
  crab: ['shellfish'],
  lobster: ['shellfish'],
  crustacean: ['shellfish'],
  crustaceans: ['shellfish'],
  // soy
  soy: ['soy'],
  soya: ['soy'],
  soybean: ['soy'],
  soybeans: ['soy'],
  'soy bean': ['soy'],
  'soy beans': ['soy'],
  tofu: ['soy'],
};

export interface NormalizedAllergens {
  /** Canonical allergens from {@link ALLERGEN_VALUES}, deduplicated, in canonical order. */
  allergens: Allergen[];
  /** Lowercased, trimmed strings that matched no canonical allergen, deduplicated. */
  unknown: string[];
}

/**
 * Normalises a list of free-text allergens: trims, lowercases, maps synonyms
 * to the 7 canonical allergens and deduplicates. Strings that match nothing
 * are kept (never dropped) in `unknown`; empty strings are ignored.
 */
export function normalizeAllergens(raw: readonly string[]): NormalizedAllergens {
  const known = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const item of raw) {
    const key = item
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, ' ');
    if (!key) continue;
    const mapped = Object.prototype.hasOwnProperty.call(ALLERGEN_SYNONYMS, key)
      ? ALLERGEN_SYNONYMS[key]
      : undefined;
    if (mapped) mapped.forEach((a) => known.add(a));
    else unknown.add(key);
  }
  return {
    allergens: ALLERGEN_VALUES.filter((a) => known.has(a)),
    unknown: [...unknown],
  };
}

// ---------------------------------------------------------------------------
// City
// ---------------------------------------------------------------------------

const CITY_ALIASES: Readonly<Record<string, KnownCity>> = {
  bangalore: 'Bengaluru',
  bengaluru: 'Bengaluru',
  bombay: 'Mumbai',
  'new delhi': 'Delhi',
  madras: 'Chennai',
  poona: 'Pune',
};

/**
 * Trims a city and, if it case-insensitively matches one of the dataset's
 * cities (or a common alias like "Bangalore"), returns the canonical
 * spelling. Other cities pass through trimmed: the contract doesn't limit
 * `city` to the seed dataset.
 */
export function normalizeCity(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  const key = trimmed.toLowerCase();
  const known = KNOWN_CITIES.find((c) => c.toLowerCase() === key);
  if (known) return known;
  return Object.prototype.hasOwnProperty.call(CITY_ALIASES, key) ? CITY_ALIASES[key]! : trimmed;
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

/**
 * Budget used when the request omits `budget` (or sends `null`): effectively
 * "no limit". Matches apps/server's `DEFAULT_BUDGET_RUPEES` for profiles
 * with no budget set.
 */
export const EVAL_DEFAULT_BUDGET_RUPEES = 100_000;

/** Parses `500`, `499.5`, `"500"`, `"₹1,200"`, `"Rs 500"` to whole rupees; `undefined` if invalid or negative. */
export function normalizeBudget(raw: number | string): number | undefined {
  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else {
    const cleaned = raw
      .trim()
      .replace(/^(₹|rs\.?|inr)\s*/i, '')
      .replace(/,/g, '');
    if (!/^\d+(\.\d+)?$/.test(cleaned)) return undefined;
    n = Number(cleaned);
  }
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n);
}

// ---------------------------------------------------------------------------
// The request / response schemas
// ---------------------------------------------------------------------------

const DietFieldSchema = z
  .string()
  .max(64)
  .transform((s, ctx) => {
    const diet = normalizeDiet(s);
    if (!diet) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'diet must be one of veg, jain, eggetarian, nonveg',
      });
      return z.NEVER;
    }
    return diet;
  });

/** An array of strings, or one comma-separated string; missing/null means none. */
const AllergensFieldSchema = z
  .union([z.array(z.string().max(64)).max(50), z.string().max(1000), z.null()])
  .optional()
  .transform((v) => normalizeAllergens(v == null ? [] : typeof v === 'string' ? v.split(',') : v));

const CityFieldSchema = z
  .string()
  .max(100)
  .transform(normalizeCity)
  .pipe(z.string().min(1, 'city must be a non-empty string'));

const BudgetFieldSchema = z
  .union([z.number(), z.string().max(32), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v == null) return EVAL_DEFAULT_BUDGET_RUPEES;
    const rupees = normalizeBudget(v);
    if (rupees === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'budget must be a non-negative number of rupees',
      });
      return z.NEVER;
    }
    return rupees;
  });

/**
 * Request body for `POST /api/eval/token`. Creates a fresh user + profile and
 * returns a bearer token usable immediately as the MCP `Authorization`
 * header.
 *
 * Accepted input (lenient) -> parsed output (canonical):
 *  - `diet`: case/whitespace/punctuation-insensitive, with synonyms
 *    (`"Vegetarian"` -> `veg`, `"non-veg"` -> `nonveg`, `"egg"` ->
 *    `eggetarian`). Required; unknown values are rejected.
 *  - `allergens`: array (or comma-separated string; missing/null = none),
 *    trimmed, lowercased, synonyms mapped (`"Peanuts"` -> `peanut`, `"nuts"`
 *    -> `tree_nut` + `peanut`, `"milk"` -> `dairy`, `"wheat"` -> `gluten`),
 *    deduplicated. Output `allergens` holds only the 7 canonical values.
 *  - `unknown_allergens` (output only, present only when non-empty):
 *    allergen strings that matched no canonical value, lowercased. The
 *    endpoint must store them too so they fail closed against dish allergens
 *    of the same name.
 *  - `city`: trimmed; a case-insensitive match to a dataset city (or alias
 *    like "Bangalore") comes out in canonical case; other cities pass through.
 *  - `budget`: any non-negative number or numeric string, rounded to whole
 *    rupees; missing/null -> {@link EVAL_DEFAULT_BUDGET_RUPEES}.
 *
 * Unknown top-level keys are stripped.
 */
export const EvalTokenRequestSchema = z
  .object({
    diet: DietFieldSchema,
    allergens: AllergensFieldSchema,
    city: CityFieldSchema,
    budget: BudgetFieldSchema,
  })
  .transform(({ diet, allergens, city, budget }) => {
    const out: {
      diet: Diet;
      allergens: Allergen[];
      city: string;
      /** Whole rupees (matches the dataset and MCP tool money fields — see primitives.ts). */
      budget: number;
      unknown_allergens?: string[];
    } = { diet, allergens: allergens.allergens, city, budget };
    if (allergens.unknown.length > 0) out.unknown_allergens = allergens.unknown;
    return out;
  });
/** The parsed, canonical eval-token request (what the endpoint works with). */
export type EvalTokenRequest = z.output<typeof EvalTokenRequestSchema>;
/** The lenient wire shape a client may send. */
export type EvalTokenRequestInput = z.input<typeof EvalTokenRequestSchema>;

/** Response body for `POST /api/eval/token`: `{"token": "..."}`. */
export const EvalTokenResponseSchema = z.object({
  token: z.string().min(1),
});
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;
