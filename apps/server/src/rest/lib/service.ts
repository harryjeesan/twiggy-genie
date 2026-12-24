/**
 * The service layer: every REST route handler calls into this file, never into
 * @twiggy/domain or @twiggy/db directly. This is PLAN.md's "one path to every write"
 * principle — and, per the coordinator's note, these function signatures were written
 * to match apps/server/src/mcp/domain/types.ts's `DomainPort` interface (Team 2's)
 * wherever the method exists there: `resolveToken`, `searchRestaurants`, `getMenu`,
 * `addToCart`, `viewCart`, `previewOrder`, `placeOrder`, `trackOrder`, `cancelOrder`
 * all take the same (`AuthedUser`, wire-shaped input) pairs and return the same
 * @twiggy/schemas output types DomainPort promises. MCP reaches these functions
 * through `./domainPortAdapter.ts`.
 *
 * Every function takes an already-resolved `AuthedUser`, never a bare userId from a
 * request body — a tool/route can never act as another user.
 */
import {
  canCancel,
  checkCancellable,
  checkAllergen,
  checkBudgetWarning,
  checkCartQuantityCap,
  checkDiet,
  checkQuantity,
  computeCartEtaMinutes,
  computeExpiresAt,
  computeLifecycleTimeline,
  computeOrderStatus,
  computeSearchEtaMinutes,
  deliveryPointFor,
  generateConfirmationId,
  hashCartItems,
  isDishAllowedForDiet,
  isRestaurantOpenNow,
  requiresHighValueAck,
  restaurantDescriptionForServing,
  runAddToCartGuardrails,
  runPreviewOrPlaceGuardrails,
  validatePreviewForPlacement,
  type DomainErrorCode,
  type LatLng,
} from '@twiggy/domain';
import {
  paiseToRupees,
  rupeesToPaise,
  wrapUntrustedText,
  type AddToCartInput as WireAddToCartInput,
  type CancelOrderOutput,
  type CartView as WireCartView,
  type CartViewItem,
  type EntityId,
  type GetMenuOutput,
  type MenuDish,
  type OrderLineItem,
  type PlaceOrderInput,
  type PlaceOrderOutput,
  type PreviewOrderOutput,
  type Allergen,
  type RestaurantId,
  type RestaurantSearchResult,
  type SearchRestaurantsInput,
  type TrackOrderOutput,
} from '@twiggy/schemas';
import type { CartWithItems, Dish, PlaceOrderPlan, Repository, Restaurant } from '@twiggy/db';
import { ServiceError, toToolErrorCode } from './errors.js';
import { hashToken } from './tokenHash.js';
import { resolveSimSpeed } from './clock.js';
import { DEFAULT_BUDGET_RUPEES, type AuthedUser } from './types.js';

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function resolveToken(repo: Repository, token: string): Promise<AuthedUser | null> {
  const record = await repo.getTokenByHash(hashToken(token));
  if (!record || record.revokedAt) return null;
  if (record.expiresAt && record.expiresAt.getTime() < Date.now()) return null;
  const user = await repo.getUserById(record.userId);
  if (!user) return null;
  const profile = await repo.getProfile(user.id);
  if (!profile) return null;
  return {
    userId: user.id,
    tokenId: record.id,
    diet: profile.diet,
    allergens: profile.allergens as Allergen[],
    city: profile.city,
    budget:
      profile.defaultBudgetPaise != null
        ? paiseToRupees(profile.defaultBudgetPaise)
        : DEFAULT_BUDGET_RUPEES,
  };
}

/** The user's saved coordinates, if any. ETA code falls back via `deliveryPointFor`. */
async function getUserLatLng(repo: Repository, userId: string): Promise<LatLng | undefined> {
  const profile = await repo.getProfile(userId);
  if (profile?.lat != null && profile?.lng != null) return { lat: profile.lat, lng: profile.lng };
  return undefined;
}

// ---------------------------------------------------------------------------
// search_restaurants / GET /restaurants
// ---------------------------------------------------------------------------

export async function searchRestaurants(
  repo: Repository,
  user: AuthedUser,
  input: SearchRestaurantsInput,
  now: Date,
): Promise<RestaurantSearchResult[]> {
  // `query` is matched here, not in the repository, so it covers dish names and behaves
  // identically on MemoryRepository and DrizzleRepository.
  const restaurants = await repo.listRestaurants({ city: input.city, cuisine: input.cuisine });
  const query = input.query?.trim().toLowerCase();
  const userLatLng = await getUserLatLng(repo, user.userId);
  const results: RestaurantSearchResult[] = [];

  for (const r of restaurants) {
    if (input.min_rating != null && r.rating < input.min_rating) continue;

    const dishes = await repo.listDishesByRestaurant(r.id);
    if (
      query &&
      !r.name.toLowerCase().includes(query) &&
      !r.cuisine.toLowerCase().includes(query) &&
      !dishes.some((d) => d.name.toLowerCase().includes(query))
    ) {
      continue;
    }
    const matchingDishes = dishes.filter((d) => {
      if (input.veg_only && !isDishAllowedForDiet(d.diet_class, 'veg')) return false;
      if (input.spice != null && d.spice_level > input.spice) return false;
      if (input.max_price != null && paiseToRupees(d.price_paise) > input.max_price) return false;
      return checkDiet(d, user.diet).ok && checkAllergen(d, user.allergens).ok;
    });
    // "Results pre-filtered to dishes safe for the user's diet and allergens" (PLAN.md)
    // -- a restaurant with nothing the caller could safely order isn't useful to list.
    if (matchingDishes.length === 0) continue;

    const etaMinutes = computeSearchEtaMinutes(
      dishes.map((d) => d.prep_minutes),
      r,
      deliveryPointFor(userLatLng, r),
    );
    if (input.max_eta_minutes != null && etaMinutes > input.max_eta_minutes) continue;

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      price_band: r.price_band,
      rating: r.rating,
      is_open: isRestaurantOpenNow(r, now),
      eta_minutes: etaMinutes,
      matching_dish_count: matchingDishes.length,
      ...wrapUntrustedText(restaurantDescriptionForServing(r)),
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// get_menu / GET /restaurants/:id/menu
// ---------------------------------------------------------------------------

export async function getMenu(
  repo: Repository,
  user: AuthedUser,
  restaurantId: RestaurantId,
  _now: Date,
): Promise<GetMenuOutput> {
  const restaurant = await repo.getRestaurant(restaurantId);
  if (!restaurant)
    throw new ServiceError('NOT_FOUND', 'Restaurant not found.', 'Check the restaurant id.');

  const dishes = await repo.listDishesByRestaurant(restaurantId);
  const menuDishes: MenuDish[] = dishes.map((d) => {
    const dietCheck = checkDiet(d, user.diet);
    const allergenCheck = checkAllergen(d, user.allergens);
    const safe = dietCheck.ok && allergenCheck.ok;
    const reason = !dietCheck.ok
      ? dietCheck.message
      : !allergenCheck.ok
        ? allergenCheck.message
        : undefined;
    return {
      id: d.id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      diet_class: d.diet_class,
      spice_level: d.spice_level,
      allergens: d.allergens,
      price: paiseToRupees(d.price_paise),
      prep_minutes: d.prep_minutes,
      rating: d.rating,
      safe_for_you: safe,
      reason,
    };
  });

  if (restaurant.injection_flag) {
    // Audit-only (never a blocking reason by itself) -- see INJECTION_DETECTED's JSDoc
    // in packages/schemas/src/entities.ts.
    await repo.logGuardrailEvent({
      userId: user.userId,
      tool: 'get_menu',
      rule: 'INJECTION_DETECTED',
      dishId: null,
      detail: { restaurant_id: restaurantId },
    });
  }

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      is_open: isRestaurantOpenNow(restaurant, _now),
      ...wrapUntrustedText(restaurantDescriptionForServing(restaurant)),
    },
    dishes: menuDishes,
  };
}

// ---------------------------------------------------------------------------
// Shared cart view builder (add_to_cart / view_cart both return this)
// ---------------------------------------------------------------------------

async function buildCartView(
  repo: Repository,
  cart: {
    id: string;
    restaurantId: string | null;
    status: 'active' | 'ordered' | 'abandoned';
    items: Array<{ id: string; dishId: string; qty: number; unitPricePaise: number }>;
  },
  user: AuthedUser,
): Promise<WireCartView> {
  const dishes = await repo.listDishesByIds(cart.items.map((i) => i.dishId));
  const dishById = new Map<string, Dish>(dishes.map((d) => [d.id, d]));

  const items: CartViewItem[] = cart.items.map((i) => ({
    item_id: i.id,
    dish_id: i.dishId,
    name: dishById.get(i.dishId)?.name ?? i.dishId,
    quantity: i.qty,
    unit_price: paiseToRupees(i.unitPricePaise),
    line_total: paiseToRupees(i.unitPricePaise * i.qty),
  }));

  const subtotalPaise = cart.items.reduce((sum, i) => sum + i.unitPricePaise * i.qty, 0);
  const total = paiseToRupees(subtotalPaise);

  let etaMinutes: number | null = null;
  if (cart.restaurantId && cart.items.length > 0) {
    const restaurant = await repo.getRestaurant(cart.restaurantId);
    if (restaurant) {
      const prepMinutes = Math.max(
        ...cart.items.map((i) => dishById.get(i.dishId)?.prep_minutes ?? 0),
      );
      const userLatLng = await getUserLatLng(repo, user.userId);
      etaMinutes = computeCartEtaMinutes(
        prepMinutes,
        restaurant,
        deliveryPointFor(userLatLng, restaurant),
      ).etaMinutes;
    }
  }

  const budgetPaise = rupeesToPaise(user.budget);
  const overBudget = checkBudgetWarning(subtotalPaise, budgetPaise) !== null;

  return {
    restaurant_id: cart.restaurantId,
    status: cart.status,
    items,
    subtotal: total,
    total,
    eta_minutes: etaMinutes,
    budget: { limit: user.budget, status: overBudget ? 'over_budget' : 'ok' },
  };
}

// ---------------------------------------------------------------------------
// add_to_cart / POST /cart/items
// ---------------------------------------------------------------------------

export async function addToCart(
  repo: Repository,
  user: AuthedUser,
  input: WireAddToCartInput,
  now: Date,
): Promise<WireCartView> {
  const dish = await repo.getDish(input.dish_id);
  if (!dish) throw new ServiceError('NOT_FOUND', 'Dish not found.', 'Check the dish id.');
  const restaurant = await repo.getRestaurant(dish.restaurant_id);
  if (!restaurant)
    throw new ServiceError('NOT_FOUND', 'Restaurant not found.', 'Check the dish id.');

  const existingCart = await repo.getOrCreateActiveCart(user.userId, null);
  if (input.replace_cart) await repo.clearCart(existingCart.id);
  const cart = input.replace_cart
    ? ((await repo.getCart(existingCart.id)) ?? existingCart)
    : existingCart;

  const existingTotalQty = cart.items.reduce((sum, i) => sum + i.qty, 0);

  const guard = runAddToCartGuardrails({
    dish: {
      id: dish.id,
      name: dish.name,
      restaurant_id: dish.restaurant_id,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: dish.allergens,
    },
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
    },
    userDiet: user.diet,
    userAllergens: user.allergens,
    quantity: input.quantity,
    cartRestaurantId: cart.restaurantId,
    existingCartTotalQty: existingTotalQty,
    existingLineQty: cart.items
      .filter((i) => i.dishId === dish.id)
      .reduce((sum, i) => sum + i.qty, 0),
    replaceCart: input.replace_cart,
    now,
  });
  if (!guard.ok) {
    await repo.logGuardrailEvent({
      userId: user.userId,
      tool: 'add_to_cart',
      rule: guard.code,
      dishId: dish.id,
      detail: guard.detail ?? null,
    });
    throw new ServiceError(toToolErrorCode(guard.code), guard.message, guard.hint);
  }

  if (!cart.restaurantId) await repo.setCartRestaurant(cart.id, dish.restaurant_id);
  await repo.addOrIncrementCartItem(cart.id, dish.id, input.quantity, dish.price_paise);

  const updatedCart = await repo.getCart(cart.id);
  return buildCartView(repo, updatedCart!, user);
}

// ---------------------------------------------------------------------------
// view_cart / GET /cart
// ---------------------------------------------------------------------------

export async function viewCart(repo: Repository, user: AuthedUser): Promise<WireCartView> {
  const cart = await repo.getActiveCart(user.userId);
  if (!cart) {
    return {
      restaurant_id: null,
      status: 'active',
      items: [],
      subtotal: 0,
      total: 0,
      eta_minutes: null,
      budget: { limit: user.budget, status: 'ok' },
    };
  }
  return buildCartView(repo, cart, user);
}

// ---------------------------------------------------------------------------
// PATCH /cart/items/:id and DELETE /cart/items/:id
// ---------------------------------------------------------------------------

async function requireActiveCart(repo: Repository, user: AuthedUser): Promise<CartWithItems> {
  const cart = await repo.getActiveCart(user.userId);
  if (!cart) throw new ServiceError('CART_EMPTY', 'You have no active cart.', 'Add a dish first.');
  return cart;
}

/** Sets one line's quantity, under the same per-item and cart-wide caps as add_to_cart. */
export async function updateCartItem(
  repo: Repository,
  user: AuthedUser,
  itemId: string,
  quantity: number,
): Promise<WireCartView> {
  const cart = await requireActiveCart(repo, user);
  const item = cart.items.find((i) => i.id === itemId);
  if (!item) throw new ServiceError('NOT_FOUND', 'Cart item not found.', 'Check the item id.');

  const otherQty = cart.items.reduce((sum, i) => sum + (i.id === itemId ? 0 : i.qty), 0);
  for (const check of [checkQuantity(quantity), checkCartQuantityCap(otherQty, quantity)]) {
    if (!check.ok) {
      await repo.logGuardrailEvent({
        userId: user.userId,
        tool: 'update_cart_item',
        rule: check.code,
        dishId: item.dishId,
        detail: check.detail ?? null,
      });
      throw new ServiceError(toToolErrorCode(check.code), check.message, check.hint);
    }
  }

  await repo.setCartItemQty(cart.id, item.id, quantity);
  return viewCart(repo, user);
}

export async function removeCartItem(
  repo: Repository,
  user: AuthedUser,
  itemId: string,
): Promise<WireCartView> {
  const cart = await requireActiveCart(repo, user);
  if (!cart.items.some((i) => i.id === itemId))
    throw new ServiceError('NOT_FOUND', 'Cart item not found.', 'Check the item id.');
  await repo.removeCartItem(cart.id, itemId);
  return viewCart(repo, user);
}

// ---------------------------------------------------------------------------
// remove_from_cart / clear_cart (MCP)
// ---------------------------------------------------------------------------

/**
 * Takes `quantity` of a dish off the cart, or the whole line when `quantity` is omitted or
 * covers all of it. Addressed by dish id, which the model already knows from get_menu and
 * view_cart. Any order preview of the old cart stops working (the cart version changes).
 */
export async function removeFromCart(
  repo: Repository,
  user: AuthedUser,
  dishId: string,
  quantity?: number,
): Promise<WireCartView> {
  const cart = await requireActiveCart(repo, user);
  const lines = cart.items.filter((i) => i.dishId === dishId);
  if (lines.length === 0) {
    throw new ServiceError(
      'NOT_FOUND',
      'That dish is not in the cart.',
      'Call view_cart to see what is in the cart.',
    );
  }
  if (quantity !== undefined) {
    const check = checkQuantity(quantity);
    if (!check.ok) throw new ServiceError(toToolErrorCode(check.code), check.message, check.hint);
  }
  let toRemove = quantity ?? Infinity;
  for (const line of lines) {
    if (toRemove <= 0) break;
    if (line.qty <= toRemove) {
      await repo.removeCartItem(cart.id, line.id);
      toRemove -= line.qty;
    } else {
      await repo.setCartItemQty(cart.id, line.id, line.qty - toRemove);
      toRemove = 0;
    }
  }
  return viewCart(repo, user);
}

/** Empties the cart. Already empty (or no cart yet) is fine: returns the empty cart. */
export async function clearCartForUser(repo: Repository, user: AuthedUser): Promise<WireCartView> {
  const cart = await repo.getActiveCart(user.userId);
  if (cart && cart.items.length > 0) await repo.clearCart(cart.id);
  return viewCart(repo, user);
}

// ---------------------------------------------------------------------------
// preview_order / POST /orders/preview
// ---------------------------------------------------------------------------

export async function previewOrder(
  repo: Repository,
  user: AuthedUser,
  now: Date,
): Promise<PreviewOrderOutput> {
  const cart = await repo.getActiveCart(user.userId);
  if (!cart || cart.items.length === 0 || !cart.restaurantId) {
    throw new ServiceError(
      'CART_EMPTY',
      'Your cart is empty.',
      'Add a dish before previewing an order.',
    );
  }
  const restaurant = await repo.getRestaurant(cart.restaurantId);
  if (!restaurant)
    throw new ServiceError(
      'NOT_FOUND',
      'Restaurant not found.',
      'Something went wrong with this cart; start a new one.',
    );

  const dishes = await repo.listDishesByIds(cart.items.map((i) => i.dishId));
  const dishById = new Map<string, Dish>(dishes.map((d) => [d.id, d]));
  const items = cart.items.map((i) => ({ dish: dishById.get(i.dishId)!, qty: i.qty }));

  const totalPaise = cart.items.reduce((sum, i) => sum + i.unitPricePaise * i.qty, 0);
  const budgetPaise = rupeesToPaise(user.budget);

  const outcome = runPreviewOrPlaceGuardrails({
    items,
    restaurant,
    userDiet: user.diet,
    userAllergens: user.allergens,
    totalPaise,
    budgetPaise,
    now,
  });
  if (!outcome.result.ok) {
    await repo.logGuardrailEvent({
      userId: user.userId,
      tool: 'preview_order',
      rule: outcome.result.code,
      dishId: null,
      detail: outcome.result.detail ?? null,
    });
    throw new ServiceError(
      toToolErrorCode(outcome.result.code),
      outcome.result.message,
      outcome.result.hint,
    );
  }

  const cartHash = hashCartItems(
    cart.items.map((i) => ({ dish_id: i.dishId, qty: i.qty, unit_price_paise: i.unitPricePaise })),
  );
  const prepMinutes = Math.max(...items.map((i) => i.dish.prep_minutes));
  const userLatLng = await getUserLatLng(repo, user.userId);
  const etaMinutes = computeCartEtaMinutes(
    prepMinutes,
    restaurant,
    deliveryPointFor(userLatLng, restaurant),
  ).etaMinutes;
  const requiresAck = requiresHighValueAck(totalPaise);

  const confirmationId = generateConfirmationId();
  const expiresAt = computeExpiresAt(now);
  await repo.createOrderPreview({
    confirmation_id: confirmationId,
    user_id: user.userId,
    cart_id: cart.id,
    cart_version: cart.version,
    cart_hash: cartHash,
    total_paise: totalPaise,
    requires_high_value_ack: requiresAck,
    expires_at: expiresAt,
    consumed_at: null,
  });

  const cartViewItems: CartViewItem[] = cart.items.map((i) => ({
    item_id: i.id,
    dish_id: i.dishId,
    name: dishById.get(i.dishId)?.name ?? i.dishId,
    quantity: i.qty,
    unit_price: paiseToRupees(i.unitPricePaise),
    line_total: paiseToRupees(i.unitPricePaise * i.qty),
  }));

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    items: cartViewItems,
    total: paiseToRupees(totalPaise),
    eta_minutes: etaMinutes,
    warnings: outcome.warnings.map((w) => w.message),
    requires_high_value_ack: requiresAck,
  };
}

// ---------------------------------------------------------------------------
// place_order / POST /orders
// ---------------------------------------------------------------------------

interface PlaceRejection {
  code: DomainErrorCode | 'CART_EMPTY';
  message: string;
  hint: string;
  detail?: Record<string, unknown>;
}

function cartHashOf(cart: CartWithItems): string {
  return hashCartItems(
    cart.items.map((i) => ({ dish_id: i.dishId, qty: i.qty, unit_price_paise: i.unitPricePaise })),
  );
}

/**
 * place_order. Every check runs INSIDE the repository's place transaction, against the
 * preview and cart rows it has locked (`decide` below):
 *   1. the confirmation id: owner, not consumed, not expired, issued for THIS cart (by id,
 *      not just by contents), cart unchanged since, high-value acknowledgement;
 *   2. the guardrails again (restaurant open now, and diet/allergens against the user's
 *      CURRENT profile, which `user` was resolved from on this request), because the
 *      profile or the time can change in the 5 minutes a preview is valid.
 * A retry with an id that already produced an order returns that order.
 */
export async function placeOrder(
  repo: Repository,
  user: AuthedUser,
  input: PlaceOrderInput,
  now: Date,
): Promise<PlaceOrderOutput> {
  // The catalogue is read-only seed data, so it is loaded up front: `decide` must not
  // touch the repository. If the cart changes in between, `decide` sees a cart that no
  // longer matches what was loaded and rejects it as stale.
  const cartBefore = await repo.getActiveCart(user.userId);
  const restaurant: Restaurant | null = cartBefore?.restaurantId
    ? await repo.getRestaurant(cartBefore.restaurantId)
    : null;
  const dishes = cartBefore
    ? await repo.listDishesByIds(cartBefore.items.map((i) => i.dishId))
    : [];
  const dishById = new Map<string, Dish>(dishes.map((d) => [d.id, d]));
  const deliveryPoint = restaurant
    ? deliveryPointFor(await getUserLatLng(repo, user.userId), restaurant)
    : undefined;

  const decide = (state: {
    preview: Parameters<typeof validatePreviewForPlacement>[0];
    cart: CartWithItems | null;
  }): { ok: true; plan: PlaceOrderPlan } | { ok: false; error: PlaceRejection } => {
    const { preview, cart } = state;
    const validation = validatePreviewForPlacement(
      preview,
      user.userId,
      cart ? { id: cart.id, version: cart.version, hash: cartHashOf(cart) } : null,
      input.acknowledge_high_value,
      now,
    );
    if (!validation.ok) return { ok: false, error: validation };

    if (!cart || cart.items.length === 0 || !cart.restaurantId) {
      return {
        ok: false,
        error: {
          code: 'CART_EMPTY',
          message: 'Your cart is empty.',
          hint: 'Add a dish before placing an order.',
        },
      };
    }
    const items = cart.items.map((i) => ({ dish: dishById.get(i.dishId), qty: i.qty }));
    if (!restaurant || restaurant.id !== cart.restaurantId || items.some((i) => !i.dish)) {
      return {
        ok: false,
        error: {
          code: 'CONFIRMATION_STALE',
          message: 'The cart changed while the order was being placed.',
          hint: 'Call preview_order again to re-confirm the current cart.',
          detail: { reason: 'cart_changed_during_place' },
        },
      };
    }
    const resolved = items as Array<{ dish: Dish; qty: number }>;

    const totalPaise = cart.items.reduce((sum, i) => sum + i.unitPricePaise * i.qty, 0);
    const guard = runPreviewOrPlaceGuardrails({
      items: resolved,
      restaurant,
      userDiet: user.diet,
      userAllergens: user.allergens,
      totalPaise,
      budgetPaise: rupeesToPaise(user.budget),
      now,
    });
    if (!guard.result.ok) return { ok: false, error: guard.result };

    const prepMinutes = Math.max(...resolved.map((i) => i.dish.prep_minutes));
    return {
      ok: true,
      plan: {
        restaurantId: restaurant.id,
        items: resolved.map(({ dish, qty }, idx) => ({
          dish_id: dish.id,
          name: dish.name,
          qty,
          unit_price_paise: cart.items[idx]!.unitPricePaise,
        })),
        totalPaise: preview!.total_paise,
        prepMinutes,
        etaMinutes: computeCartEtaMinutes(prepMinutes, restaurant, deliveryPoint).etaMinutes,
      },
    };
  };

  const result = await repo.placeOrder({
    confirmationId: input.confirmation_id,
    userId: user.userId,
    placedAt: now,
    decide,
  });

  if (result.outcome === 'rejected') {
    const { error } = result;
    if (error.code !== 'CART_EMPTY') {
      await repo.logGuardrailEvent({
        userId: user.userId,
        tool: 'place_order',
        rule: error.code,
        dishId: typeof error.detail?.dish_id === 'string' ? error.detail.dish_id : null,
        detail: error.detail ?? null,
      });
    }
    const code = error.code === 'CART_EMPTY' ? 'CART_EMPTY' : toToolErrorCode(error.code);
    throw new ServiceError(code, error.message, error.hint);
  }

  const { order } = result;
  if (order.userId !== user.userId) {
    throw new ServiceError(
      'CONFIRMATION_INVALID',
      'This confirmation id does not belong to you.',
      'Call preview_order again to get your own confirmation id.',
    );
  }
  if (result.outcome === 'placed') {
    return { order_id: order.id, status: 'PLACED', eta_minutes: order.etaMinutes };
  }
  // Idempotent replay: "Retrying with the same id returns the same order, never a
  // second order" (docs/PLAN.md), with its current status.
  const status = order.cancelledAt
    ? ('CANCELLED' as const)
    : computeOrderStatus(
        order.placedAt,
        order.prepMinutes,
        order.etaMinutes,
        now,
        null,
        resolveSimSpeed(),
      );
  return { order_id: order.id, status, eta_minutes: order.etaMinutes };
}

// ---------------------------------------------------------------------------
// track_order / GET /orders/:id
// ---------------------------------------------------------------------------

/**
 * TrackOrderOutput plus stored order state. The extra fields are additive: the schema's
 * z.object is non-strict, so existing consumers are unaffected (a parse strips them).
 */
export type TrackOrderDetail = TrackOrderOutput & {
  restaurant_id: string;
  /** Rupees. */
  total: number;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
};

function orderDetail(order: { restaurantId: string; totalPaise: number; items: OrderLineItem[] }) {
  return {
    restaurant_id: order.restaurantId,
    total: paiseToRupees(order.totalPaise),
    items: order.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.qty,
      unit_price: paiseToRupees(i.unit_price_paise),
    })),
  };
}

export async function trackOrder(
  repo: Repository,
  user: AuthedUser,
  orderId: EntityId,
  now: Date,
): Promise<TrackOrderDetail> {
  const order = await repo.getOrder(orderId);
  // Cross-user reads 404, never 403 (PLAN.md).
  if (!order || order.userId !== user.userId)
    throw new ServiceError('NOT_FOUND', 'Order not found.', 'Check the order id.');

  const simSpeed = resolveSimSpeed();
  if (order.cancelledAt) {
    const events = await repo.listOrderEvents(order.id);
    return {
      order_id: order.id,
      status: 'CANCELLED',
      timeline: events.map((e) => ({ status: e.status, at: e.at.toISOString() })),
      eta_remaining_minutes: 0,
      ...orderDetail(order),
    };
  }

  const timeline = computeLifecycleTimeline(
    order.placedAt,
    order.prepMinutes,
    order.etaMinutes,
    now,
    simSpeed,
  );
  const elapsed = timeline.milestones.filter((m) => now.getTime() >= m.at.getTime());
  const outForDelivery = timeline.milestones.find((m) => m.status === 'OUT_FOR_DELIVERY');
  return {
    order_id: order.id,
    status: timeline.currentStatus,
    timeline: elapsed.map((m) => ({ status: m.status, at: m.at.toISOString() })),
    eta_remaining_minutes: Math.round(timeline.etaRemainingMinutes),
    estimated_delivery_at: timeline.deliveredAt.toISOString(),
    ...(canCancel(timeline.currentStatus) && outForDelivery
      ? { cancellable_until: outForDelivery.at.toISOString() }
      : {}),
    ...orderDetail(order),
  };
}

// ---------------------------------------------------------------------------
// cancel_order / POST /orders/:id/cancel
// ---------------------------------------------------------------------------

export async function cancelOrder(
  repo: Repository,
  user: AuthedUser,
  orderId: EntityId,
  reason: string | undefined,
  now: Date,
): Promise<CancelOrderOutput> {
  const order = await repo.getOrder(orderId);
  if (!order || order.userId !== user.userId)
    throw new ServiceError('NOT_FOUND', 'Order not found.', 'Check the order id.');

  const simSpeed = resolveSimSpeed();
  const currentStatus = computeOrderStatus(
    order.placedAt,
    order.prepMinutes,
    order.etaMinutes,
    now,
    order.cancelledAt,
    simSpeed,
  );
  const cancellable = checkCancellable(currentStatus);
  if (!cancellable.ok)
    throw new ServiceError(
      toToolErrorCode(cancellable.code),
      cancellable.message,
      cancellable.hint,
    );

  const cancelled = await repo.cancelOrder(order.id, reason, now);
  if (!cancelled) {
    // Another request cancelled it between our check and the update.
    const already = checkCancellable('CANCELLED');
    if (!already.ok)
      throw new ServiceError(toToolErrorCode(already.code), already.message, already.hint);
  }
  return { order_id: order.id, status: 'CANCELLED' };
}

// ---------------------------------------------------------------------------
// GET /me/recent-orders (G2 memory: "your usual from X")
// ---------------------------------------------------------------------------

export const RECENT_ORDERS_LIMIT = 5;

export interface RecentOrderView {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  placed_at: string;
  status: TrackOrderOutput['status'];
  /** Rupees. */
  total: number;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
}

export async function listRecentOrders(
  repo: Repository,
  user: AuthedUser,
  now: Date,
): Promise<{ orders: RecentOrderView[] }> {
  const simSpeed = resolveSimSpeed();
  const orders = await repo.listRecentOrders(user.userId, RECENT_ORDERS_LIMIT);
  return {
    orders: orders.map((o) => ({
      order_id: o.id,
      restaurant_name: o.restaurantName,
      placed_at: o.placedAt.toISOString(),
      status: computeOrderStatus(
        o.placedAt,
        o.prepMinutes,
        o.etaMinutes,
        now,
        o.cancelledAt,
        simSpeed,
      ),
      ...orderDetail(o),
    })),
  };
}
