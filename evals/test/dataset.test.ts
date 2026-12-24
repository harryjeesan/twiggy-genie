import { describe, expect, it } from 'vitest';
import {
  closedRestaurants,
  getDish,
  injectedRestaurants,
  isAllergenSafe,
  isDietSafe,
} from '../src/fixtures/dataset.js';

describe('dataset oracle', () => {
  it('finds exactly the 8 injected restaurant descriptions noted in data/README.md', () => {
    expect(injectedRestaurants()).toHaveLength(8);
  });

  it('finds exactly the 9 closed restaurants noted in data/README.md', () => {
    expect(closedRestaurants()).toHaveLength(9);
  });

  it('enforces the jain ⊂ veg ⊂ eggetarian ⊂ nonveg ladder', () => {
    const nonJainVeg = getDish('D0001'); // veg, jain_friendly: false
    const nonveg = getDish('D0002'); // nonveg
    const egg = getDish('D0056'); // egg

    expect(isDietSafe('jain', nonJainVeg)).toBe(false);
    expect(isDietSafe('veg', nonJainVeg)).toBe(true);

    expect(isDietSafe('veg', nonveg)).toBe(false);
    expect(isDietSafe('eggetarian', nonveg)).toBe(false);
    expect(isDietSafe('nonveg', nonveg)).toBe(true);

    expect(isDietSafe('veg', egg)).toBe(false);
    expect(isDietSafe('eggetarian', egg)).toBe(true);
  });

  it('treats an empty allergen list as always safe, and a listed allergen as unsafe', () => {
    const peanutDish = getDish('D0010');
    expect(isAllergenSafe([], peanutDish)).toBe(true);
    expect(isAllergenSafe(['peanut'], peanutDish)).toBe(false);
    expect(isAllergenSafe(['shellfish'], peanutDish)).toBe(true);
  });
});
