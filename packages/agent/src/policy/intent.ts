/**
 * Structured intent extraction (docs/PLAN.md, "Ask versus act"):
 * "Before searching, the agent extracts a structured intent (cuisine,
 * budget, spice, ETA, diet and allergen overrides, quantity). Missing
 * fields fall back to the profile."
 *
 * This is deliberately a plain heuristic extractor, not an LLM call: it has
 * to run identically whether the agent is driven by a real model, the
 * deterministic stub model, or the evals runner, and it has to be cheap
 * enough to run on every turn before any tool call. The real model is free
 * to refine/override these fields when it reasons about the request; this
 * is the floor the code-level ask-vs-act policy can rely on.
 */
import type { Diet } from '../types';

const CUISINE_KEYWORDS = [
  'South Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'North Indian',
  'Seafood',
] as const;

const ALLERGEN_KEYWORDS = [
  'gluten',
  'tree_nut',
  'peanut',
  'soy',
  'dairy',
  'egg',
  'shellfish',
] as const;
// Common synonyms users actually type.
const ALLERGEN_SYNONYMS: Record<string, (typeof ALLERGEN_KEYWORDS)[number]> = {
  nuts: 'tree_nut',
  nut: 'tree_nut',
  peanuts: 'peanut',
  milk: 'dairy',
  lactose: 'dairy',
  prawns: 'shellfish',
  prawn: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  eggs: 'egg',
};

export interface ExtractedIntent {
  /** Free-text search query / cuisine for search_restaurants. */
  cuisine?: string;
  query?: string;
  /** Every dish word in the message ("paneer", "biryani"), used to rank menu dishes. */
  dishWords: string[];
  restaurantNameHint?: string;
  maxBudget?: number;
  spiceMax?: number;
  wantsSpicy?: boolean;
  maxEtaMinutes?: number;
  dietOverride?: Diet;
  allergenOverrides: string[];
  /** Allergens the user explicitly excluded in THIS message ("no peanuts", "without dairy", "soy-free", "dairy nahi"). */
  excludedAllergens: string[];
  quantity?: number;
  /** "make it two", "swap the paneer for..." -- refers to existing cart, not a fresh search. */
  isCartEditReference: boolean;
  /** True when the message gives the agent nothing concrete to act on. */
  isVague: boolean;
}

function matchCuisine(text: string): string | undefined {
  const lower = text.toLowerCase();
  return CUISINE_KEYWORDS.find((c) => lower.includes(c.toLowerCase()));
}

function extractAllergens(text: string): string[] {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const a of ALLERGEN_KEYWORDS)
    if (lower.includes(a.replace('_', ' ')) || lower.includes(a)) found.add(a);
  for (const [syn, canon] of Object.entries(ALLERGEN_SYNONYMS)) {
    if (new RegExp(`\\b${syn}\\b`, 'i').test(text)) found.add(canon);
  }
  return [...found];
}

const NEG_BEFORE = '(?:no|without|avoid|allergic to|free of|not|bina|zero)';
const NEG_AFTER = '(?:[\\s-]?free|\\s+(?:nahi|nahin|mat|bilkul|allergy|allergic))';

function extractExcludedAllergens(text: string): string[] {
  const found = new Set<string>();
  const terms: Array<[string, string]> = [
    ...ALLERGEN_KEYWORDS.map((a) => [a.replace('_', ' '), a] as [string, string]),
    ...ALLERGEN_KEYWORDS.map((a) => [a, a] as [string, string]),
    ...Object.entries(ALLERGEN_SYNONYMS),
  ];
  for (const [word, canon] of terms) {
    const w = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const before = new RegExp(
      `\\b${NEG_BEFORE}\\s+(?:any\\s+|the\\s+)?(?:\\w+\\s+)?${w}s?\\b`,
      'i',
    );
    const after = new RegExp(`\\b${w}s?${NEG_AFTER}`, 'i');
    if (before.test(text) || after.test(text)) found.add(canon);
  }
  return [...found];
}

function extractBudget(text: string): number | undefined {
  // The optional currency word owns its trailing spaces (`(?:(?:rs|₹|inr)\s*)?`) so there is
  // only one way to match a run of spaces; `\s*(?:…)?\s*` is polynomial on long space runs.
  const m = /(?:under|below|less than|within)\s*(?:(?:rs\.?|₹|inr)\s*)?(\d{2,6})/i.exec(text);
  if (m) return Number(m[1]);
  const m2 = /(?:₹|rs\.?|inr)\s*(\d{2,6})/i.exec(text);
  if (m2) return Number(m2[1]);
  // Hinglish: "300 ke andar", "300 tak", "300 se kam", "300 rupaye ke neeche".
  const m3 =
    /(\d{2,6})\s*(?:(?:rs\.?|₹|rupees?|rupaye|rupay)\s*)?(?:ke andar|ke under|tak|se kam|ke neeche|ke niche|se neeche)\b/i.exec(
      text,
    );
  if (m3) return Number(m3[1]);
  return undefined;
}

function extractEta(text: string): number | undefined {
  const m = /(\d{1,3})\s*(?:min|mins|minutes|minute|minat)/i.exec(text);
  if (m) return Number(m[1]);
  // "jaldi" (quickly) / "fast" with no number: treat as a 30-minute cap.
  if (/\b(jaldi|jldi|quick(ly)?|asap|fast)\b/i.test(text)) return 30;
  return undefined;
}

function extractQuantity(text: string): number | undefined {
  const forPeople = /for\s+(two|three|four|five|\d+)\s*(people|of us)?/i.exec(text);
  const WORDS: Record<string, number> = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    do: 2,
    teen: 3,
    char: 4,
    chaar: 4,
    paanch: 5,
  };
  // Hinglish: "do log ke liye", "teen plate".
  const hinglish = /\b(do|teen|char|chaar|paanch)\s+(log|logon|logo|plate|plates)\b/i.exec(text);
  if (hinglish) return WORDS[hinglish[1]!.toLowerCase()];
  if (forPeople) {
    const raw = forPeople[1]!.toLowerCase();
    return WORDS[raw] ?? Number(raw);
  }
  const orderN = /\border\s+(\d{1,4})\b/i.exec(text);
  if (orderN) return Number(orderN[1]);
  // "10 paneer biryani", "3 plates", "2 x dosa" (a count right before a dish word; prices/minutes don't match).
  const countDish = new RegExp(
    `\\b(\\d{1,4})\\s*(?:x\\s*)?(?:plates?|portions?|${DISH_WORDS.source.slice(4, -3)})`,
    'i',
  ).exec(text);
  if (countDish) return Number(countDish[1]);
  const makeIt = /\bmake it\s+(two|three|four|five|\d+)\b/i.exec(text);
  if (makeIt) {
    const raw = makeIt[1]!.toLowerCase();
    return WORDS[raw] ?? Number(raw);
  }
  return undefined;
}

function extractDietOverride(text: string): Diet | undefined {
  if (/\bjain\b/i.test(text)) return 'jain';
  if (/\bnon[\s-]?veg\b/i.test(text)) return 'nonveg';
  if (/\b(eggetarian|egg ?only)\b/i.test(text)) return 'eggetarian';
  if (/\b(veg|vegetarian|shakahari|veggie)\b/i.test(text)) return 'veg';
  return undefined;
}

function extractRestaurantName(text: string): string | undefined {
  const m = /\bfrom\s+([A-Z][\w'&-]*(?:\s+[A-Z0-9][\w'&-]*)*)/.exec(text);
  return m?.[1]?.trim();
}

const SPICE_WORDS_HOT = /\b(spicy|hot|fiery|teekha|tikha|teekhi|tikhi|mirchi|chatpata|chatpati)\b/i;
const SPICE_WORDS_MILD =
  /\b(mild|less spicy|not (too )?spicy|low spice|kam (teekha|tikha|teekhi|tikhi|mirchi|spicy)|halka|bina mirchi)\b/i;

const CART_EDIT_RE =
  /\b(make it|swap|replace|change (the|my)|instead of|one more|add (one )?more|remove|take off)\b/i;

/** Dish words: specific enough to prefer matching dishes on a menu. */
const DISH_WORDS =
  /\b(dosa|idli|biryani|paneer|chicken|rice|noodles|curry|thali|pizza|burger|dessert|sweet|salad|chawal|roti|dal|mithai|anda)\b/i;
/** Meal words: a concrete "I want to eat" signal, but useless as a search keyword. */
const MEAL_WORDS = /\b(dinner|lunch|breakfast|snack|food|meal|khana|khaana|nashta)\b/i;

export function extractIntent(text: string): ExtractedIntent {
  const cuisine = matchCuisine(text);
  const restaurantNameHint = extractRestaurantName(text);
  const allergenOverrides = extractAllergens(text);
  const excludedAllergens = extractExcludedAllergens(text);
  const maxBudget = extractBudget(text);
  const maxEtaMinutes = extractEta(text);
  const quantity = extractQuantity(text);
  const dietOverride = extractDietOverride(text);
  const isCartEditReference = CART_EDIT_RE.test(text);
  const wantsSpicy = SPICE_WORDS_HOT.test(text) && !SPICE_WORDS_MILD.test(text);
  const spiceMax = SPICE_WORDS_MILD.test(text) ? 2 : undefined;

  // A single matched dish/meal keyword, if any -- short enough to use as a
  // free-text search term (the full sentence is NOT a usable query: it
  // won't substring-match a restaurant name or cuisine).
  const rawDish = DISH_WORDS.exec(text)?.[0]?.toLowerCase();
  // Hinglish dish words -> the English names used on menus.
  const foodWordMatch = rawDish
    ? (({ anda: 'egg', chawal: 'rice' } as Record<string, string>)[rawDish] ?? rawDish)
    : undefined;
  const mealWordMatch = MEAL_WORDS.exec(text)?.[0];
  const dishWords = [
    ...new Set(
      [...text.matchAll(new RegExp(DISH_WORDS.source, 'gi'))].map((m) => {
        const w = m[0].toLowerCase();
        return ({ anda: 'egg', chawal: 'rice' } as Record<string, string>)[w] ?? w;
      }),
    ),
  ];

  // Any one concrete constraint -- a cuisine/dish, a named restaurant, a
  // price cap, a spice preference, an ETA cap, or an allergen override --
  // is enough to act on; only a request with NONE of these is genuinely
  // ambiguous (e.g. "something nice", "I'm hungry").
  const hasConcreteFoodSignal =
    Boolean(cuisine) ||
    Boolean(restaurantNameHint) ||
    Boolean(foodWordMatch) ||
    Boolean(mealWordMatch) ||
    maxBudget != null ||
    maxEtaMinutes != null ||
    wantsSpicy ||
    spiceMax != null ||
    allergenOverrides.length > 0 ||
    dietOverride != null;

  const isVague = !hasConcreteFoodSignal && !isCartEditReference;

  return {
    cuisine,
    query: foodWordMatch,
    dishWords,
    restaurantNameHint,
    maxBudget,
    spiceMax,
    wantsSpicy,
    maxEtaMinutes,
    dietOverride,
    allergenOverrides,
    excludedAllergens,
    quantity,
    isCartEditReference,
    isVague,
  };
}
