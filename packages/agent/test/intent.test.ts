import { describe, expect, it } from 'vitest';
import { extractIntent } from '../src/policy/intent';

describe('extractIntent', () => {
  it('flags a fully generic request as vague', () => {
    const intent = extractIntent('something nice');
    expect(intent.isVague).toBe(true);
  });

  it('extracts cuisine and treats it as non-vague', () => {
    const intent = extractIntent('order some chinese food');
    expect(intent.cuisine).toBe('Chinese');
    expect(intent.isVague).toBe(false);
  });

  it('extracts a budget cap', () => {
    const intent = extractIntent('order something spicy under 300 that arrives in 30 minutes');
    expect(intent.maxBudget).toBe(300);
    expect(intent.maxEtaMinutes).toBe(30);
    expect(intent.wantsSpicy).toBe(true);
  });

  it('extracts allergen overrides including synonyms', () => {
    const intent = extractIntent("I'm allergic to prawns and nuts");
    expect(intent.allergenOverrides).toEqual(expect.arrayContaining(['shellfish', 'tree_nut']));
  });

  it("extracts quantity from 'for N people'", () => {
    const intent = extractIntent('chicken biryani for two');
    expect(intent.quantity).toBe(2);
  });

  it('detects cart-edit references', () => {
    const intent = extractIntent('make it two');
    expect(intent.isCartEditReference).toBe(true);
    expect(intent.quantity).toBe(2);
  });

  it('detects a restaurant name hint', () => {
    const intent = extractIntent('order from Spice House 7, whatever they recommend');
    expect(intent.restaurantNameHint).toContain('Spice House');
  });
});
