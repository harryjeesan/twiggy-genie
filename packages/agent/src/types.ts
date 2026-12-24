/**
 * MCP tool contract types for the agent.
 *
 * The single source of truth is `@twiggy/schemas` (Team 6): the real `/mcp`
 * server registers its tools with exactly these schemas, so the agent, the
 * mock fixture server and the real server can't drift apart. This file only
 * re-exports them, plus a few agent-local aliases kept for backwards
 * compatibility with existing callers (`apps/web`, `evals/`).
 */
import { z } from 'zod';
import {
  AllergenSchema,
  DietSchema,
  RupeesSchema,
  type CartView,
  type CartViewItem,
  type Diet,
} from '@twiggy/schemas';

export {
  DietSchema,
  AllergenSchema,
  HIGH_VALUE_THRESHOLD_RUPEES,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  RestaurantSearchResultSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  MenuDishSchema,
  AddToCartInputSchema,
  AddToCartOutputSchema,
  CartViewSchema,
  CartViewItemSchema,
  ViewCartOutputSchema,
  PreviewOrderOutputSchema,
  PlaceOrderInputSchema,
  PlaceOrderOutputSchema,
  TrackOrderInputSchema,
  TrackOrderOutputSchema,
  CancelOrderInputSchema,
  CancelOrderOutputSchema,
  ToolErrorSchema,
  ToolErrorCodeSchema,
  EvalTokenRequestSchema,
} from '@twiggy/schemas';
export type {
  Diet,
  SearchRestaurantsInput,
  SearchRestaurantsOutput,
  RestaurantSearchResult,
  GetMenuInput,
  GetMenuOutput,
  MenuDish,
  AddToCartInput,
  CartView,
  CartViewItem,
  BudgetStatus,
  PreviewOrderOutput,
  PlaceOrderInput,
  PlaceOrderOutput,
  TrackOrderInput,
  TrackOrderOutput,
  CancelOrderInput,
  CancelOrderOutput,
  ToolError,
  ToolErrorCode,
  EvalTokenRequest,
} from '@twiggy/schemas';

/** @deprecated alias of `DietSchema` from @twiggy/schemas. */
export const dietSchema = DietSchema;

/**
 * The agent's view of the user's profile. Same fields as the
 * `/api/eval/token` request body, but `budget` is optional (a logged-in user
 * may not have set one) and `allergens` defaults to `[]`.
 */
export const userProfileSchema = z.object({
  diet: DietSchema,
  allergens: z.array(AllergenSchema).default([]),
  city: z.string().min(1),
  budget: RupeesSchema.optional(),
});
export type UserProfile = { diet: Diet; allergens: string[]; city: string; budget?: number };

/** Alias kept for existing callers: the cart shape `view_cart`/`add_to_cart` return. */
export type Cart = CartView;
export type CartItem = CartViewItem;

export const TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'remove_from_cart',
  'clear_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
