/**
 * Local types for the domain package.
 *
 * Team 6's packages/schemas (packages/schemas/src) is now the canonical source for
 * ids, money (rupees-vs-paise boundary), timestamps, the diet ladder, allergens, and
 * every entity/MCP shape — see packages/schemas/src/index.ts. As of commit 62299ad
 * ("fix(schemas): reconcile canonical error-code vocabulary") GUARDRAIL_RULE_VALUES /
 * TOOL_ERROR_CODE_VALUES are also final: ALLERGEN_CONFLICT, DIET_CONFLICT,
 * RESTAURANT_CLOSED, BUDGET_EXCEEDED (soft), HIGH_VALUE_ACK_REQUIRED, QUANTITY_INVALID,
 * CART_LIMIT_EXCEEDED, CART_RESTAURANT_CONFLICT, CONFIRMATION_INVALID,
 * CONFIRMATION_EXPIRED, CONFIRMATION_CONSUMED, CONFIRMATION_STALE, INJECTION_DETECTED
 * (audit-only), plus tool-only NOT_FOUND, CART_EMPTY, INVALID_INPUT. guardrails.ts and
 * confirmation.ts in this package use these names verbatim.
 *
 * This file now only defines what schemas does NOT cover:
 *   - the pure `GuardrailResult`/`ok`/`fail` plumbing guardrails.ts uses (schemas is
 *     data shapes, not this kind of control-flow helper)
 *   - `DomainErrorCode`, an alias of schemas' `GuardrailRule` (kept so callers have a
 *     stable domain-side name; ORDER_NOT_CANCELLABLE is now part of that vocabulary)
 *   - `GuardrailWarning` (soft, non-blocking notices: budget, high-value heads-up)
 *
 * Dish/Restaurant/Cart/CartItem/Order/OrderPreview/OrderEvent/Diet/VegType/
 * DishDietClass/Allergen all come from "@twiggy/schemas" now — do not redefine them
 * here. Money fields on those types are in PAISE (entities.ts); convert with
 * `rupeesToPaise`/`paiseToRupees` from "@twiggy/schemas" at any REST/MCP wire boundary.
 */
import type { GuardrailRule } from '@twiggy/schemas';

/**
 * Every code a domain guardrail can fail with. Identical to @twiggy/schemas'
 * `GuardrailRule` (which now includes ORDER_NOT_CANCELLABLE), so every value is also a
 * valid wire `ToolErrorCode` and flows through REST and MCP unchanged.
 */
export type DomainErrorCode = GuardrailRule;

export interface GuardrailFailure {
  ok: false;
  code: DomainErrorCode;
  message: string;
  hint: string;
  detail?: Record<string, unknown>;
}

export interface GuardrailWarning {
  code: 'BUDGET_EXCEEDED' | 'HIGH_VALUE_ACK_REQUIRED';
  message: string;
  detail?: Record<string, unknown>;
}

export interface GuardrailSuccess<T = undefined> {
  ok: true;
  value: T;
  warnings: GuardrailWarning[];
}

export type GuardrailResult<T = undefined> = GuardrailSuccess<T> | GuardrailFailure;

export function ok<T = undefined>(
  value?: T,
  warnings: GuardrailWarning[] = [],
): GuardrailSuccess<T> {
  return { ok: true, value: value as T, warnings };
}

export function fail(
  code: DomainErrorCode,
  message: string,
  hint: string,
  detail?: Record<string, unknown>,
): GuardrailFailure {
  return { ok: false, code, message, hint, detail };
}
