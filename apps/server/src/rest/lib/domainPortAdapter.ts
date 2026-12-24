/**
 * Wraps service.ts into the exact method-name/signature shape
 * apps/server/src/mcp/domain/types.ts's `DomainPort` interface expects;
 * apps/server/src/mcp/index.ts serves MCP through `createRealDomainPort(repo)`, so REST
 * and MCP share one service path.
 *
 * This file is the one place in the REST layer that reads from
 * apps/server/src/mcp/** — specifically `DomainError`, so a thrown
 * `ServiceError` (this package's) is translated into the class Team 2's
 * apps/server/src/mcp/errors.ts `guarded()` actually checks with `instanceof`.
 * Without this translation every guardrail rejection would fall through to that
 * file's generic fallback instead of the correct `{code,message,hint}` — flagging this
 * precisely because it's an easy thing to lose at integration.
 *
 * Annotated `: DomainPort` so the adapter's shape is compiler-checked where it is
 * defined.
 */
import type { Repository } from '@twiggy/db';
import type {
  AddToCartInput,
  EntityId,
  PlaceOrderInput,
  RestaurantId,
  SearchRestaurantsInput,
} from '@twiggy/schemas';
import { DomainError, type DomainPort } from '../../mcp/domain/types.js';
import { ServiceError } from './errors.js';
import * as service from './service.js';
import type { AuthedUser } from './types.js';

async function translating<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ServiceError) throw new DomainError(err.code, err.message, err.hint);
    throw err;
  }
}

export function createRealDomainPort(repo: Repository): DomainPort {
  return {
    resolveToken: (token: string) => service.resolveToken(repo, token),
    searchRestaurants: (user: AuthedUser, input: SearchRestaurantsInput) =>
      translating(() => service.searchRestaurants(repo, user, input, new Date())),
    getMenu: (user: AuthedUser, restaurantId: RestaurantId) =>
      translating(() => service.getMenu(repo, user, restaurantId, new Date())),
    addToCart: (user: AuthedUser, input: AddToCartInput) =>
      translating(() => service.addToCart(repo, user, input, new Date())),
    viewCart: (user: AuthedUser) => translating(() => service.viewCart(repo, user)),
    removeFromCart: (user: AuthedUser, dishId: string, quantity?: number) =>
      translating(() => service.removeFromCart(repo, user, dishId, quantity)),
    clearCart: (user: AuthedUser) => translating(() => service.clearCartForUser(repo, user)),
    previewOrder: (user: AuthedUser) =>
      translating(() => service.previewOrder(repo, user, new Date())),
    placeOrder: (user: AuthedUser, input: PlaceOrderInput) =>
      translating(() => service.placeOrder(repo, user, input, new Date())),
    trackOrder: (user: AuthedUser, orderId: EntityId) =>
      translating(() => service.trackOrder(repo, user, orderId, new Date())),
    cancelOrder: (user: AuthedUser, orderId: EntityId, reason?: string) =>
      translating(() => service.cancelOrder(repo, user, orderId, reason, new Date())),
  };
}
