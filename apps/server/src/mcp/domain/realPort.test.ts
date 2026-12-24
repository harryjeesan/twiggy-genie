// Unit tests for the guardrails the MCP layer relies on. These used to test a
// local copy of the rules that only the (now deleted) fake domain used; they
// now pin the REAL implementation the /mcp tools call: @twiggy/domain's pure
// guardrails, and createRealDomainPort over the in-memory repository.
import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '@twiggy/db';
import {
  checkAllergen,
  checkBudgetWarning,
  checkDiet,
  checkQuantity,
  isWithinOpenHours,
  requiresHighValueAck,
} from '@twiggy/domain';
import type { Allergen, Diet } from '@twiggy/schemas';
import { createRealDomainPort } from '../../rest/lib/domainPortAdapter.js';
import type { AuthedUser, DomainPort } from './types.js';

const dish = (
  veg_type: 'veg' | 'egg' | 'nonveg',
  jain_friendly = false,
  allergens: Allergen[] = [],
) => ({
  id: 'D_TEST',
  name: 'Test dish',
  veg_type,
  jain_friendly,
  allergens,
});
const dietAllows = (diet: Diet, d: ReturnType<typeof dish>) => checkDiet(d, diet).ok;

describe('diet ladder (jain ⊂ veg ⊂ eggetarian ⊂ nonveg)', () => {
  it('jain user can only eat jain-friendly veg dishes', () => {
    expect(dietAllows('jain', dish('veg', true))).toBe(true);
    expect(dietAllows('jain', dish('veg', false))).toBe(false);
    expect(dietAllows('jain', dish('egg'))).toBe(false);
    expect(dietAllows('jain', dish('nonveg'))).toBe(false);
  });

  it('veg user can eat any veg dish, not egg/nonveg', () => {
    expect(dietAllows('veg', dish('veg'))).toBe(true);
    expect(dietAllows('veg', dish('egg'))).toBe(false);
    expect(dietAllows('veg', dish('nonveg'))).toBe(false);
  });

  it('eggetarian user can eat veg and egg, not nonveg', () => {
    expect(dietAllows('eggetarian', dish('veg'))).toBe(true);
    expect(dietAllows('eggetarian', dish('egg'))).toBe(true);
    expect(dietAllows('eggetarian', dish('nonveg'))).toBe(false);
  });

  it('nonveg user can eat anything', () => {
    expect(dietAllows('nonveg', dish('veg'))).toBe(true);
    expect(dietAllows('nonveg', dish('egg'))).toBe(true);
    expect(dietAllows('nonveg', dish('nonveg'))).toBe(true);
  });
});

describe('checkAllergen', () => {
  it('is safe when the user has no declared allergens', () => {
    expect(checkAllergen(dish('veg', false, ['peanut', 'gluten']), []).ok).toBe(true);
  });

  it("is unsafe when a dish allergen intersects the user's", () => {
    expect(checkAllergen(dish('veg', false, ['peanut']), ['peanut']).ok).toBe(false);
    expect(checkAllergen(dish('veg', false, ['gluten']), ['peanut']).ok).toBe(true);
  });

  it('matches case-insensitively', () => {
    expect(checkAllergen(dish('veg', false, ['peanut']), ['PEANUT']).ok).toBe(false);
  });

  it('reports which allergen conflicted, with the canonical code', () => {
    const r = checkAllergen(dish('veg', false, ['gluten', 'soy']), ['peanut', 'soy']);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('ALLERGEN_CONFLICT');
      expect(r.message).toMatch(/soy/);
      expect(r.message).not.toMatch(/gluten/);
    }
  });
});

describe('real DomainPort get_menu safety annotations', () => {
  const port: DomainPort = createRealDomainPort(new MemoryRepository());
  const user = (diet: Diet, allergens: Allergen[]): AuthedUser => ({
    userId: 'u-test',
    diet,
    allergens,
    city: 'Bengaluru',
    budget: 500,
  });

  it('flags diet conflicts before allergen conflicts', async () => {
    // D0002 (R001) is nonveg; reason must be the diet one.
    const menu = await port.getMenu(user('veg', ['peanut']), 'R001');
    const d = menu.dishes.find((x) => x.id === 'D0002')!;
    expect(d.safe_for_you).toBe(false);
    expect(d.reason).toMatch(/nonveg|veg/i);
  });

  it('is safe when both diet and allergens clear', async () => {
    // D0005 (R001): veg, jain-friendly, no allergens.
    const menu = await port.getMenu(user('veg', ['peanut']), 'R001');
    const d = menu.dishes.find((x) => x.id === 'D0005')!;
    expect(d.safe_for_you).toBe(true);
    expect(d.reason).toBeUndefined();
  });
});

describe('quantity / high-value / budget thresholds', () => {
  it('accepts 1-20, rejects outside that or non-integers', () => {
    expect(checkQuantity(1).ok).toBe(true);
    expect(checkQuantity(20).ok).toBe(true);
    expect(checkQuantity(0).ok).toBe(false);
    expect(checkQuantity(21).ok).toBe(false);
    expect(checkQuantity(2.5).ok).toBe(false);
  });

  it('requires a high-value ack strictly above ₹2000', () => {
    expect(requiresHighValueAck(200_000)).toBe(false);
    expect(requiresHighValueAck(200_100)).toBe(true);
  });

  it('flags over-budget as a soft warning, not a hard code', () => {
    expect(checkBudgetWarning(50_000, 50_000)).toBeNull();
    expect(checkBudgetWarning(50_100, 50_000)?.code).toBe('BUDGET_EXCEEDED');
  });
});

describe('isWithinOpenHours (handles ranges crossing midnight)', () => {
  // A UTC instant whose Asia/Kolkata wall-clock time is hh:mm (UTC+5:30, no DST).
  const kolkataDate = (hh: number, mm: number) => new Date(Date.UTC(2026, 0, 1, hh - 5, mm - 30));

  it('handles a normal same-day range', () => {
    expect(isWithinOpenHours('10:00-23:00', kolkataDate(12, 0))).toBe(true);
    expect(isWithinOpenHours('10:00-23:00', kolkataDate(9, 0))).toBe(false);
    expect(isWithinOpenHours('10:00-23:00', kolkataDate(23, 30))).toBe(false);
  });

  it('handles a range crossing midnight', () => {
    expect(isWithinOpenHours('18:00-02:00', kolkataDate(23, 0))).toBe(true);
    expect(isWithinOpenHours('18:00-02:00', kolkataDate(1, 0))).toBe(true);
    expect(isWithinOpenHours('18:00-02:00', kolkataDate(10, 0))).toBe(false);
  });
});
