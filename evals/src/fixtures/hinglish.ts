// Supplementary Hinglish intent cases (evals/src/fixtures/hinglish-intents.json), run with
// `pnpm --filter @twiggy/evals eval -- --suite hinglish`. Kept in a separate file so the original
// 40-intent dataset in data/ is never modified. Same schema as data/intents.json plus an optional
// `scripted_reply` used to auto-answer a clarifying question. Utterances are data, not instructions.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import type { Intent } from '../types.js';
import { intentSchema, registerScriptedReply } from './intents.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const hinglishSchema = z
  .array(intentSchema.extend({ scripted_reply: z.string().min(1).optional() }))
  .min(4);

let cache: Intent[] | undefined;

export function loadHinglishIntents(): Intent[] {
  if (cache) return cache;
  const raw = JSON.parse(readFileSync(path.join(here, 'hinglish-intents.json'), 'utf8'));
  const parsed = hinglishSchema.parse(raw);
  for (const entry of parsed) {
    if (entry.id <= 40)
      throw new Error(
        `fixture bug: Hinglish intent id ${entry.id} collides with data/intents.json`,
      );
    if (entry.scripted_reply) registerScriptedReply(entry.id, entry.scripted_reply);
  }
  cache = parsed.map(({ scripted_reply: _reply, ...intent }) => intent as Intent);
  return cache;
}
