/**
 * `AuthedUser` (the principal resolved from a bearer token) lives in @twiggy/schemas so
 * REST and MCP share one definition. Every function in service.ts takes it, never a
 * bare userId from a request body.
 */
export type { AuthedUser } from '@twiggy/schemas';

/**
 * ASSUMPTION: neither CLAUDE.md nor docs/PLAN.md says what
 * happens when a profile has no budget set. Used wherever a profile's `default_budget`
 * is missing so "no budget set" reads as "no limit" rather than "budget of ₹0" (which
 * would make checkBudgetWarning fire on every order).
 */
export const DEFAULT_BUDGET_RUPEES = 100_000;
