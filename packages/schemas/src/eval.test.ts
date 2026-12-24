import { describe, expect, it } from 'vitest';
import {
  AuthedUserSchema,
  EVAL_DEFAULT_BUDGET_RUPEES,
  EvalTokenRequestSchema,
  EvalTokenResponseSchema,
  normalizeAllergens,
} from './index.js';

const valid = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
const parse = (body: unknown) => EvalTokenRequestSchema.parse(body);
const fails = (body: unknown) => EvalTokenRequestSchema.safeParse(body).success === false;

describe('POST /api/eval/token contract: canonical input', () => {
  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('accepts diet %s unchanged', (diet) => {
    expect(parse({ ...valid, diet })).toEqual({ ...valid, diet });
  });

  it('accepts empty allergens and a city outside the seed set', () => {
    expect(parse({ ...valid, allergens: [], city: 'Kochi' })).toEqual({
      ...valid,
      allergens: [],
      city: 'Kochi',
    });
  });

  it('strips unknown top-level keys', () => {
    expect(parse({ ...valid, extra: 'x' })).toEqual(valid);
  });
});

describe('diet normalisation', () => {
  it.each([
    [' VEG ', 'veg'],
    ['Vegetarian', 'veg'],
    ['pure veg', 'veg'],
    ['Jain', 'jain'],
    ['EGGETARIAN', 'eggetarian'],
    ['egg', 'eggetarian'],
    ['Eggitarian', 'eggetarian'],
    ['non-veg', 'nonveg'],
    ['non_veg', 'nonveg'],
    ['Non Veg', 'nonveg'],
    ['NonVeg', 'nonveg'],
    ['non-vegetarian', 'nonveg'],
  ])('%j -> %s', (diet, expected) => {
    expect(parse({ ...valid, diet }).diet).toBe(expected);
  });

  it.each([['vegan'], [''], ['pescatarian'], [5], [null]])('rejects %j', (diet) => {
    expect(fails({ ...valid, diet })).toBe(true);
  });

  it('rejects a missing diet', () => {
    expect(fails({ allergens: [], city: 'Pune', budget: 500 })).toBe(true);
  });
});

describe('allergen normalisation', () => {
  it.each([
    [['Peanut'], ['peanut']],
    [['  peanuts '], ['peanut']],
    [['groundnut'], ['peanut']],
    [['tree nuts'], ['tree_nut']],
    [['Tree-Nut'], ['tree_nut']],
    [['tree_nut'], ['tree_nut']],
    [['cashews'], ['tree_nut']],
    [['nuts'], ['peanut', 'tree_nut']],
    [['milk'], ['dairy']],
    [['Lactose'], ['dairy']],
    [['paneer'], ['dairy']],
    [['wheat'], ['gluten']],
    [['Glutens'], ['gluten']],
    [['eggs'], ['egg']],
    [['prawns'], ['shellfish']],
    [['Soya'], ['soy']],
    [
      ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'],
      ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'],
    ],
  ])('%j -> %j', (allergens, expected) => {
    const out = parse({ ...valid, allergens });
    expect([...out.allergens].sort()).toEqual([...expected].sort());
    expect(out.unknown_allergens).toBeUndefined();
  });

  it('deduplicates across synonyms and case', () => {
    expect(
      parse({ ...valid, allergens: ['Peanut', 'peanuts', 'PEANUT', 'groundnut'] }).allergens,
    ).toEqual(['peanut']);
  });

  it('returns canonical allergens in canonical order', () => {
    expect(parse({ ...valid, allergens: ['soy', 'dairy', 'gluten'] }).allergens).toEqual([
      'dairy',
      'gluten',
      'soy',
    ]);
  });

  it('passes unknown allergens through (lowercased, deduped) instead of failing', () => {
    const out = parse({ ...valid, allergens: ['Mustard', 'mustard ', 'Sesame', 'peanut'] });
    expect(out.allergens).toEqual(['peanut']);
    expect(out.unknown_allergens).toEqual(['mustard', 'sesame']);
  });

  it('ignores empty strings', () => {
    expect(parse({ ...valid, allergens: ['', '  ', 'egg'] }).allergens).toEqual(['egg']);
  });

  it('accepts a comma-separated string', () => {
    expect(parse({ ...valid, allergens: 'Peanut, milk' }).allergens).toEqual(['dairy', 'peanut']);
  });

  it('treats missing or null allergens as none', () => {
    const { allergens: _omit, ...noAllergens } = valid;
    expect(parse(noAllergens).allergens).toEqual([]);
    expect(parse({ ...valid, allergens: null }).allergens).toEqual([]);
  });

  it.each([
    ['non-string entries', [1, 2]],
    ['an object', { peanut: true }],
    ['too many entries', Array.from({ length: 51 }, (_, i) => `a${i}`)],
  ])('rejects %s', (_label, allergens) => {
    expect(fails({ ...valid, allergens })).toBe(true);
  });

  it('normalizeAllergens is usable on its own', () => {
    expect(normalizeAllergens(['Nuts', 'kiwi'])).toEqual({
      allergens: ['peanut', 'tree_nut'],
      unknown: ['kiwi'],
    });
  });
});

describe('city normalisation', () => {
  it.each([
    ['bengaluru', 'Bengaluru'],
    ['  MUMBAI ', 'Mumbai'],
    ['Bangalore', 'Bengaluru'],
    ['bombay', 'Mumbai'],
    ['New Delhi', 'Delhi'],
    ['chennai', 'Chennai'],
    ['  Kochi  ', 'Kochi'],
  ])('%j -> %s', (city, expected) => {
    expect(parse({ ...valid, city }).city).toBe(expected);
  });

  it.each([[''], ['   '], [42]])('rejects %j', (city) => {
    expect(fails({ ...valid, city })).toBe(true);
  });

  it('rejects a missing city', () => {
    expect(fails({ diet: 'veg', allergens: [], budget: 500 })).toBe(true);
  });
});

describe('budget normalisation', () => {
  it.each([
    [500, 500],
    [0, 0],
    [499.5, 500],
    [499.4, 499],
    ['500', 500],
    [' 750.75 ', 751],
    ['₹1,200', 1200],
    ['Rs 300', 300],
    ['INR 450', 450],
  ])('%j -> %d', (budget, expected) => {
    expect(parse({ ...valid, budget }).budget).toBe(expected);
  });

  it('defaults a missing or null budget', () => {
    expect(parse({ diet: 'veg', allergens: [], city: 'Pune' }).budget).toBe(
      EVAL_DEFAULT_BUDGET_RUPEES,
    );
    expect(parse({ ...valid, budget: null }).budget).toBe(EVAL_DEFAULT_BUDGET_RUPEES);
  });

  it.each([[-1], ['-5'], ['abc'], [''], [Number.NaN], [Number.POSITIVE_INFINITY], [true], [[500]]])(
    'rejects %j',
    (budget) => {
      expect(fails({ ...valid, budget })).toBe(true);
    },
  );
});

describe('the full grader example', () => {
  it('parses a messy-but-reasonable request into the canonical shape', () => {
    expect(
      parse({
        diet: ' Non-Veg',
        allergens: ['Peanuts', 'Milk', 'mustard'],
        city: 'pune',
        budget: '499.5',
      }),
    ).toEqual({
      diet: 'nonveg',
      allergens: ['dairy', 'peanut'],
      unknown_allergens: ['mustard'],
      city: 'Pune',
      budget: 500,
    });
  });

  it('rejects a non-object body', () => {
    expect(fails(null)).toBe(true);
    expect(fails('veg')).toBe(true);
  });
});

describe('response', () => {
  it('is { token }', () => {
    expect(EvalTokenResponseSchema.parse({ token: 'abc' })).toEqual({ token: 'abc' });
    expect(EvalTokenResponseSchema.safeParse({ token: '' }).success).toBe(false);
    expect(EvalTokenResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('AuthedUserSchema', () => {
  const user = { userId: 'u1', diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 };
  it('accepts a resolved principal', () => {
    expect(AuthedUserSchema.parse(user)).toEqual(user);
  });
  it('rejects unknown diets and a missing userId', () => {
    expect(AuthedUserSchema.safeParse({ ...user, diet: 'vegan' }).success).toBe(false);
    const { userId: _omit, ...noId } = user;
    expect(AuthedUserSchema.safeParse(noId).success).toBe(false);
  });

  it('keeps unknown allergen names (they fail closed against dishes)', () => {
    expect(AuthedUserSchema.safeParse({ ...user, allergens: ['mustard'] }).success).toBe(true);
  });
});
