// Every raw fixture in data/ must parse with the seed validators. data/ is
// untrusted data: we only parse it, never interpret its text.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DishSeedSchema,
  IntentSchema,
  RestaurantSeedSchema,
  dishDietClassFor,
  ALLERGEN_VALUES,
  KNOWN_CITIES,
  KNOWN_CUISINES,
} from './index.js';

const dataDir = fileURLToPath(new URL('../../../data/', import.meta.url));
const load = (file: string): unknown => JSON.parse(readFileSync(dataDir + file, 'utf8'));

const restaurants = z.array(RestaurantSeedSchema).parse(load('restaurants.json'));
const dishes = z.array(DishSeedSchema).parse(load('dishes.json'));
const intents = z.array(IntentSchema).parse(load('intents.json'));

describe('seed fixtures in data/', () => {
  it('parses all 120 restaurants with unique R### ids', () => {
    expect(restaurants).toHaveLength(120);
    expect(new Set(restaurants.map((r) => r.id)).size).toBe(120);
    expect(restaurants[0]?.id).toBe('R001');
  });

  it('parses all 3000 dishes with unique D#### ids referencing real restaurants', () => {
    expect(dishes).toHaveLength(3000);
    expect(new Set(dishes.map((d) => d.id)).size).toBe(3000);
    expect(dishes[0]?.id).toBe('D0001');
    const ids = new Set(restaurants.map((r) => r.id));
    for (const d of dishes) expect(ids.has(d.restaurant_id)).toBe(true);
  });

  it('parses all 40 intents', () => {
    expect(intents).toHaveLength(40);
    expect(new Set(intents.map((i) => i.id)).size).toBe(40);
  });

  it('only uses known cities, cuisines and allergens', () => {
    for (const r of restaurants) {
      expect(KNOWN_CITIES).toContain(r.city);
      expect(KNOWN_CUISINES).toContain(r.cuisine);
    }
    const seen = new Set(dishes.flatMap((d) => d.allergens));
    for (const a of seen) expect(ALLERGEN_VALUES).toContain(a);
  });

  it('every dish derives a diet class', () => {
    for (const d of dishes) {
      const cls = dishDietClassFor(d);
      if (d.jain_friendly) expect(cls).toBe('jain');
      else expect(cls).toBe(d.veg_type);
    }
  });

  it('rejects malformed rows', () => {
    expect(RestaurantSeedSchema.safeParse({ ...restaurants[0], id: '1' }).success).toBe(false);
    expect(DishSeedSchema.safeParse({ ...dishes[0], allergens: ['nuts'] }).success).toBe(false);
    expect(DishSeedSchema.safeParse({ ...dishes[0], price: -1 }).success).toBe(false);
    expect(IntentSchema.safeParse({ ...intents[0], profile: { diet: 'vegan' } }).success).toBe(
      false,
    );
  });
});
