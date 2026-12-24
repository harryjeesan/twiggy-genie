// Owned by Team 2 (MCP server). The interface the MCP tool layer
// (../tools/register.ts) is written against. Implemented by
// createRealDomainPort (apps/server/src/rest/lib/domainPortAdapter.ts), which
// wraps the shared service layer, so REST, MCP and Genie run the same
// packages/domain guardrails. ../index.ts assigns it to a `DomainPort`-typed
// const, so the compiler checks the two stay in step.

import type {
  AuthedUser,
  CancelOrderOutput,
  EntityId,
  GetMenuOutput,
  PlaceOrderInput,
  PlaceOrderOutput,
  PreviewOrderOutput,
  RestaurantId,
  RestaurantSearchResult,
  SearchRestaurantsInput,
  ToolErrorCode,
  TrackOrderOutput,
  AddToCartInput as WireAddToCartInput,
  CartView as WireCartView,
} from '@twiggy/schemas';

/**
 * The authenticated principal, resolved server-side from the bearer token by
 * `DomainPort.resolveToken`. Tool handlers receive this from
 * `extra.authInfo.extra.user` (see ../auth.ts) — it is NEVER accepted as a
 * tool input argument, so the model cannot act as another user.
 *
 * Shape matches the `POST /api/eval/token` contract (`@twiggy/schemas`
 * `EvalTokenRequestSchema`: diet, allergens, city, budget) plus a
 * server-assigned user id. Structurally identical to rest/lib/types.ts's
 * `AuthedUser`.
 */
export type { AuthedUser } from '@twiggy/schemas';

/**
 * Structured domain error. Thrown by DomainPort methods; caught by the tool
 * layer (../errors.ts) and turned into a CallToolResult with isError: true,
 * content [{type:"text", text: JSON.stringify({code, message, hint})}].
 *
 * `code` is drawn from `@twiggy/schemas`' `ToolErrorCodeSchema`, the one
 * vocabulary shared by REST and MCP.
 */
export class DomainError extends Error {
  code: ToolErrorCode;
  hint: string;
  constructor(code: ToolErrorCode, message: string, hint: string) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.name = 'DomainError';
  }
}

/**
 * The service-function interface the MCP tool layer calls. Every method
 * takes the already-resolved `AuthedUser` (or folds it into
 * `resolveToken`'s return) — nothing here ever trusts a userId coming from
 * tool arguments. Inputs/outputs are `@twiggy/schemas`' `mcp.ts` types
 * wherever a matching shape exists (rupees, snake_case, on-the-wire-ready),
 * so the tool layer in tools/register.ts is close to a pure pass-through.
 */
export interface DomainPort {
  resolveToken(token: string): Promise<AuthedUser | null>;

  searchRestaurants(
    user: AuthedUser,
    input: SearchRestaurantsInput,
  ): Promise<RestaurantSearchResult[]>;
  getMenu(user: AuthedUser, restaurantId: RestaurantId): Promise<GetMenuOutput>;

  addToCart(user: AuthedUser, input: WireAddToCartInput): Promise<WireCartView>;
  viewCart(user: AuthedUser): Promise<WireCartView>;
  removeFromCart(user: AuthedUser, dishId: string, quantity?: number): Promise<WireCartView>;
  clearCart(user: AuthedUser): Promise<WireCartView>;

  previewOrder(user: AuthedUser): Promise<PreviewOrderOutput>;
  placeOrder(user: AuthedUser, input: PlaceOrderInput): Promise<PlaceOrderOutput>;

  trackOrder(user: AuthedUser, orderId: EntityId): Promise<TrackOrderOutput>;
  cancelOrder(user: AuthedUser, orderId: EntityId, reason?: string): Promise<CancelOrderOutput>;
}
