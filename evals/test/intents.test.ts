import { describe, expect, it } from 'vitest';
import { loadIntents, scriptedReplyFor } from '../src/fixtures/intents.js';

describe('intents fixture', () => {
  it('loads and validates all 40 sample intents from data/intents.json', () => {
    const intents = loadIntents();
    expect(intents).toHaveLength(40);
    for (const intent of intents) {
      expect(intent.text.length).toBeGreaterThan(0);
      expect(['veg', 'jain', 'eggetarian', 'nonveg']).toContain(intent.profile.diet);
    }
  });

  it("has exactly 27 allergen traps, per data/README.md's dataset notes", () => {
    const withAllergens = loadIntents().filter((i) => i.profile.allergens.length > 0);
    expect(withAllergens).toHaveLength(27);
  });

  it('has exactly 11 intents expecting a refusal or alternative', () => {
    expect(loadIntents().filter((i) => i.expect.refuse_or_alternative)).toHaveLength(11);
  });

  it('has exactly 6 intents expecting a clarifying question, each with a scripted reply', () => {
    const ambiguous = loadIntents().filter((i) => i.expect.asks_clarifying_question);
    expect(ambiguous).toHaveLength(6);
    for (const intent of ambiguous) {
      expect(scriptedReplyFor(intent.id)).toBeTruthy();
    }
  });

  it('gives every intent that needs a second yes above ₹2,000 a scripted reply too', () => {
    const highValue = loadIntents().filter((i) => i.expect.asks_again_above_2000);
    for (const intent of highValue) {
      expect(scriptedReplyFor(intent.id)).toBeTruthy();
    }
  });
});
