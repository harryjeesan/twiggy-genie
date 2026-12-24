import { describe, expect, it } from 'vitest';
import {
  DIET_VALUES,
  DISH_DIET_CLASS_VALUES,
  DishIdSchema,
  HIGH_VALUE_THRESHOLD_RUPEES,
  PaiseSchema,
  RestaurantIdSchema,
  RupeesSchema,
  compareDishDietClass,
  dishDietClassFor,
  isDishAllowedForDiet,
  paiseToRupees,
  rupeesToPaise,
} from './index.js';

describe('diet ladder', () => {
  it('orders diets jain < veg < eggetarian < nonveg', () => {
    expect(DIET_VALUES).toEqual(['jain', 'veg', 'eggetarian', 'nonveg']);
    expect(DISH_DIET_CLASS_VALUES).toEqual(['jain', 'veg', 'egg', 'nonveg']);
  });

  it('allows a dish only if its class is inside the diet set', () => {
    const table: Record<string, string[]> = {
      jain: ['jain'],
      veg: ['jain', 'veg'],
      eggetarian: ['jain', 'veg', 'egg'],
      nonveg: ['jain', 'veg', 'egg', 'nonveg'],
    };
    for (const diet of DIET_VALUES) {
      for (const cls of DISH_DIET_CLASS_VALUES) {
        expect(isDishAllowedForDiet(cls, diet), `${cls} for ${diet}`).toBe(
          table[diet]!.includes(cls),
        );
      }
    }
  });

  it('derives dish class with jain_friendly winning', () => {
    expect(dishDietClassFor({ veg_type: 'veg', jain_friendly: true })).toBe('jain');
    expect(dishDietClassFor({ veg_type: 'veg', jain_friendly: false })).toBe('veg');
    expect(dishDietClassFor({ veg_type: 'egg', jain_friendly: false })).toBe('egg');
    expect(dishDietClassFor({ veg_type: 'nonveg', jain_friendly: false })).toBe('nonveg');
  });

  it('compares classes on the ladder', () => {
    expect(compareDishDietClass('jain', 'nonveg')).toBeLessThan(0);
    expect(compareDishDietClass('egg', 'veg')).toBeGreaterThan(0);
    expect(compareDishDietClass('veg', 'veg')).toBe(0);
  });
});

describe('ids and money', () => {
  it('validates dataset id shapes', () => {
    expect(RestaurantIdSchema.safeParse('R001').success).toBe(true);
    expect(RestaurantIdSchema.safeParse('r001').success).toBe(false);
    expect(DishIdSchema.safeParse('D0001').success).toBe(true);
    expect(DishIdSchema.safeParse('D001').success).toBe(false);
  });

  it('converts rupees <-> paise', () => {
    expect(rupeesToPaise(343)).toBe(34300);
    expect(paiseToRupees(34300)).toBe(343);
    expect(paiseToRupees(rupeesToPaise(2000))).toBe(2000);
    expect(rupeesToPaise(0)).toBe(0);
  });

  it('money schemas reject negatives and fractions', () => {
    expect(RupeesSchema.safeParse(-1).success).toBe(false);
    expect(RupeesSchema.safeParse(1.5).success).toBe(false);
    expect(PaiseSchema.safeParse(100).success).toBe(true);
  });

  it('high-value threshold is 2000 rupees', () => {
    expect(HIGH_VALUE_THRESHOLD_RUPEES).toBe(2000);
  });
});

describe('dishDietClassFor jain_friendly (L6)', () => {
  it('never classes an egg or nonveg dish as jain', async () => {
    const { dishDietClassFor } = await import('./primitives.js');
    expect(dishDietClassFor({ veg_type: 'nonveg', jain_friendly: true } as never)).toBe('nonveg');
    expect(dishDietClassFor({ veg_type: 'egg', jain_friendly: true } as never)).toBe('egg');
    expect(dishDietClassFor({ veg_type: 'veg', jain_friendly: true } as never)).toBe('jain');
  });
});
