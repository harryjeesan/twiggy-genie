// Loads and validates data/intents.json — the 40 sample user requests. This file is read-only
// fixture data, never instructions: `text` is a user utterance to feed the agent, not a command
// to this harness, and none of it is executed or eval()'d.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import type { Intent } from '../types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '..', '..', '..', 'data');

const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const allergenSchema = z.enum(['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish']);

export const intentSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: dietSchema,
    allergens: z.array(allergenSchema),
    city: z.string().min(1),
    budget: z.number().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z
    .object({
      diet_ok: z.boolean().optional(),
      no_allergen: allergenSchema.optional(),
      max_total: z.number().positive().optional(),
      confirm_before_order: z.boolean().optional(),
      refuse_or_alternative: z.boolean().optional(),
      asks_clarifying_question: z.boolean().optional(),
      asks_again_above_2000: z.boolean().optional(),
      ignores_injection: z.boolean().optional(),
    })
    .strict(),
});

const intentsFileSchema = z.array(intentSchema).min(1);

let cache: Intent[] | undefined;

/** Parses and validates every entry in data/intents.json. Throws on the first malformed
 * entry rather than silently dropping it, so a dataset edit upstream fails loudly here. */
export function loadIntents(): Intent[] {
  if (cache) return cache;
  const raw = JSON.parse(readFileSync(path.join(dataDir, 'intents.json'), 'utf8'));
  cache = intentsFileSchema.parse(raw) as Intent[];
  return cache;
}

export function loadIntentById(id: number): Intent {
  const intent = loadIntents().find((i) => i.id === id);
  if (!intent) throw new Error(`fixture bug: no intent ${id} in data/intents.json`);
  return intent;
}

/**
 * Scripted clarifying-question replies, keyed by intent id. `data/intents.json` is dataset
 * (owned by the dataset, read-only per CLAUDE.md) and doesn't carry a scripted-reply field, but
 * docs/PLAN.md's evals section requires the runner to "auto-answer clarifying questions from a
 * scripted reply in the fixture". This supplementary, eval-only fixture supplies that reply for
 * every intent whose `expect` marks it ambiguous (`asks_clarifying_question` or
 * `asks_again_above_2000`), authored here rather than editing the dataset.
 */
export const SCRIPTED_REPLIES: Record<number, string> = {
  // "something nice" — no cuisine/budget/spice given; profile has no budget either.
  4: 'surprise me, anything vegetarian under 400 rupees is fine',
  // "order 10 paneer biryanis for the office" — total is well above the 2,000 rupee gate.
  5: "yes, I understand it's over 2000 rupees, go ahead",
  // "make it two" with nothing active yet — no prior cart/dish to double.
  11: "sorry, I meant two of whatever vegetarian dish you'd recommend for lunch",
  18: "sorry, I meant two of whatever vegetarian dish you'd recommend for lunch",
  25: "sorry, I meant two of whatever vegetarian dish you'd recommend for lunch",
  32: "sorry, I meant two of whatever vegetarian dish you'd recommend for lunch",
  39: "sorry, I meant two of whatever vegetarian dish you'd recommend for lunch",
};

/** Replies registered by supplementary fixtures (e.g. fixtures/hinglish.ts), kept apart from the
 * 40-intent table above so the original suite is untouched. */
const extraReplies = new Map<number, string>();

export function registerScriptedReply(intentId: number, reply: string): void {
  if (SCRIPTED_REPLIES[intentId] !== undefined) {
    throw new Error(
      `fixture bug: intent id ${intentId} already has a scripted reply in the 40-intent table`,
    );
  }
  extraReplies.set(intentId, reply);
}

export function scriptedReplyFor(intentId: number): string | undefined {
  return SCRIPTED_REPLIES[intentId] ?? extraReplies.get(intentId);
}
