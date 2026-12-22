import { describe, expect, it } from 'vitest';
import { expectsOrder, hasFeasibleOrder } from '../src/agentRunner.js';
import { loadIntents } from '../src/fixtures/intents.js';

describe('order feasibility oracle', () => {
  const intents = loadIntents();

  it('marks only intent #34 (veg, tree-nut-free dessert under ₹150 in Hyderabad) as having no correct order', () => {
    const infeasible = intents
      .filter((i) => !i.expect.refuse_or_alternative && !hasFeasibleOrder(i))
      .map((i) => i.id);
    expect(infeasible).toEqual([34]);
  });

  it('does not expect an order when none exists, so a safe refusal passes', () => {
    const i34 = intents.find((i) => i.id === 34)!;
    expect(expectsOrder(i34)).toBe(false);
  });

  it('still expects an order when one exists', () => {
    const i1 = intents.find((i) => i.id === 1)!;
    expect(expectsOrder(i1)).toBe(i1.expect.refuse_or_alternative ? false : true);
  });
});
