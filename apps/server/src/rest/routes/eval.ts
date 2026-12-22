/**
 * `POST /api/eval/token` — the single most load-bearing endpoint in this codebase
 * (CLAUDE.md: "Required contract (graders' tests use it)"). Exported as its own Hono
 * app (`evalApp`) because the contract path is `/api/eval/token` while `restApp` lives
 * under `/api/v1`; apps/server/src/index.ts mounts it at the literal path, and `restApp`
 * also mounts it at `/eval` (-> `/api/v1/eval/token`) as an alias.
 *
 * Lenient on purpose: any 400 here fails a grader's whole test, so the shared schema
 * accepts and normalises reasonable variations of the body.
 */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { createRepository } from '@twiggy/db';
import { EvalTokenRequestSchema, EvalTokenResponseSchema, rupeesToPaise } from '@twiggy/schemas';
import { generateOpaqueToken, hashToken } from '../lib/tokenHash.js';

export const evalApp = new Hono();

const EVAL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // "tokens expire after 24 hours" (docs/PLAN.md)

evalApp.post('/token', async (c) => {
  // Optional kill switch, per docs/PLAN.md ("optionally gated by an EVAL_ENABLED flag").
  if (process.env.EVAL_ENABLED === 'false') {
    return c.json({ code: 'NOT_FOUND', message: 'The eval endpoint is disabled.' }, 404);
  }

  const body = await c.req.json().catch(() => null);
  // The schema normalises case, synonyms, city spelling and budget (packages/schemas
  // eval.ts); a missing budget becomes EVAL_DEFAULT_BUDGET_RUPEES ("no limit").
  const parsed = EvalTokenRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        code: 'INVALID_INPUT',
        message: 'Invalid eval token request.',
        issues: parsed.error.issues,
      },
      400,
    );
  }

  const repo = createRepository();
  // Eval users have no password/email of their own; a unique internal placeholder
  // keeps the users.email unique index happy without implying a real account.
  const user = await repo.createUser({
    email: `eval+${randomUUID()}@twiggy.invalid`,
    passwordHash: null,
    createdVia: 'eval',
  });
  await repo.upsertProfile(user.id, {
    diet: parsed.data.diet,
    // Unknown allergen names are stored too, so they fail closed: checkAllergen matches
    // them against dish allergens and dish names.
    allergens: [...parsed.data.allergens, ...(parsed.data.unknown_allergens ?? [])],
    city: parsed.data.city,
    address: null,
    lat: null,
    lng: null,
    defaultBudgetPaise: rupeesToPaise(parsed.data.budget),
  });

  const token = generateOpaqueToken();
  await repo.createToken({
    userId: user.id,
    tokenHash: hashToken(token),
    scope: 'eval',
    expiresAt: new Date(Date.now() + EVAL_TOKEN_TTL_MS),
  });

  return c.json(EvalTokenResponseSchema.parse({ token }), 201);
});
