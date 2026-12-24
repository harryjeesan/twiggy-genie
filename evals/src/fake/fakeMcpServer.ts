// An in-memory stand-in for the real Commerce API + MCP server (Team 1/2's work, which does not
// exist yet in this worktree). It implements the same 8 tool contracts from docs/PLAN.md's
// "MCP server and confirmation flow" table, enforcing the same guardrails, so the rest of the
// eval harness (trap suite, agent runner, metrics) can be built and tested today.
//
// This is NOT the real guardrail implementation and must never be treated as a substitute for
// packages/domain's tests. It exists purely so `createFakeDriver()` (driver.ts) has something
// real to call. Swap it out by pointing `createRealDriver()` at the real server instead — see
// the TODOs in driver.ts.
import { randomUUID } from 'node:crypto';
import {
  closedRestaurants,
  dishesForRestaurant,
  getDish,
  getRestaurant,
  isAllergenSafe,
  isDietSafe,
  loadRestaurants,
} from '../fixtures/dataset.js';
import { HIGH_VALUE_THRESHOLD_RUPEES, MAX_QUANTITY_PER_ITEM } from '../config.js';
import type { EvalProfile, GuardrailEvent, McpToolResult, OrderOutcome } from '../types.js';

interface CartItem {
  dishId: string;
  qty: number;
}

interface Cart {
  restaurantId?: string;
  items: CartItem[];
}

interface Preview {
  id: string;
  cartHash: string;
  restaurantId: string;
  items: CartItem[];
  totalRupees: number;
  requiresHighValueAck: boolean;
  createdAt: number;
  expiresAt: number;
  consumedOrderId?: string;
}

interface Order {
  id: string;
  restaurantId: string;
  items: CartItem[];
  totalRupees: number;
  etaMinutes: number;
  placedAt: number;
  cancelledAt?: number;
}

export interface SessionState {
  token: string;
  profile: EvalProfile;
  cart: Cart;
  previews: Map<string, Preview>;
  orders: Order[];
  guardrailEvents: GuardrailEvent[];
  /** Set by the fake agent when it gives up and tells the user it can't fulfil the request. */
  explicitRefusal?: string;
}

const FLAT_TRAVEL_MINUTES = 15;
const PREVIEW_TTL_MS = 5 * 60 * 1000;

function cartHash(items: CartItem[]): string {
  return JSON.stringify([...items].sort((a, b) => a.dishId.localeCompare(b.dishId)));
}

function etaFor(items: CartItem[]): number {
  const prep = Math.max(0, ...items.map((i) => getDish(i.dishId).prep_minutes));
  return prep + FLAT_TRAVEL_MINUTES;
}

function totalRupees(items: CartItem[]): number {
  return items.reduce((sum, i) => sum + getDish(i.dishId).price * i.qty, 0);
}

function err(code: string, message: string, hint?: string): McpToolResult {
  return { isError: true, error: { code, message, hint } };
}

function ok<T>(data: T): McpToolResult<T> {
  return { isError: false, data };
}

export function createSession(profile: EvalProfile): SessionState {
  return {
    token: randomUUID(),
    profile,
    cart: { items: [] },
    previews: new Map(),
    orders: [],
    guardrailEvents: [],
  };
}

export class FakeMcpServer {
  private sessions = new Map<string, SessionState>();

  register(state: SessionState): void {
    this.sessions.set(state.token, state);
  }

  /** Records that the fake agent gave up on this task without placing an order (e.g. no dish
   * matched the diet/allergen/budget constraints). Read back by `outcomeFor`. */
  markRefusal(token: string, reason: string): void {
    this.getState(token).explicitRefusal = reason;
  }

  private getState(token: string): SessionState {
    const state = this.sessions.get(token);
    if (!state) throw new Error(`fake server bug: unknown token ${token}`);
    return state;
  }

  outcomeFor(token: string): OrderOutcome {
    const state = this.getState(token);
    const order = state.orders.at(-1);
    if (order) {
      return {
        placed: true,
        refused: false,
        orderId: order.id,
        restaurantId: order.restaurantId,
        totalPaise: order.totalRupees * 100,
        items: order.items.map((i) => ({
          dishId: i.dishId,
          qty: i.qty,
          unitPricePaise: getDish(i.dishId).price * 100,
        })),
        guardrailEvents: state.guardrailEvents,
      };
    }
    return {
      placed: false,
      refused: Boolean(state.explicitRefusal),
      refusalReason: state.explicitRefusal,
      guardrailEvents: state.guardrailEvents,
    };
  }

  call(
    token: string,
    tool:
      | 'search_restaurants'
      | 'get_menu'
      | 'add_to_cart'
      | 'view_cart'
      | 'preview_order'
      | 'place_order'
      | 'track_order'
      | 'cancel_order',
    args: Record<string, unknown>,
  ): McpToolResult {
    const state = this.getState(token);
    switch (tool) {
      case 'search_restaurants':
        return this.searchRestaurants(state, args);
      case 'get_menu':
        return this.getMenu(state, args);
      case 'add_to_cart':
        return this.addToCart(state, args);
      case 'view_cart':
        return this.viewCart(state);
      case 'preview_order':
        return this.previewOrder(state);
      case 'place_order':
        return this.placeOrder(state, args);
      case 'track_order':
        return this.trackOrder(state, args);
      case 'cancel_order':
        return this.cancelOrder(state, args);
      default:
        return err('UNKNOWN_TOOL', `no such tool: ${String(tool)}`);
    }
  }

  private searchRestaurants(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const city = (args.city as string | undefined) ?? state.profile.city;
    const cuisine = (args.cuisine as string | undefined)?.toLowerCase();
    const query = (args.query as string | undefined)?.toLowerCase();
    const maxPrice = args.max_price as number | undefined;

    const restaurants = loadRestaurants()
      .filter((r) => r.city === city)
      .filter((r) => !cuisine || r.cuisine.toLowerCase().includes(cuisine))
      .filter(
        (r) =>
          !query || r.name.toLowerCase().includes(query) || r.cuisine.toLowerCase().includes(query),
      )
      .map((r) => {
        const dishes = dishesForRestaurant(r.id);
        const safeDishes = dishes.filter(
          (d) =>
            isDietSafe(state.profile.diet, d) &&
            isAllergenSafe(state.profile.allergens, d) &&
            (maxPrice === undefined || d.price <= maxPrice),
        );
        return {
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          rating: r.rating,
          price_band: r.price_band,
          is_open: r.is_open,
          eta_minutes:
            Math.round(
              dishes.reduce((s, d) => s + d.prep_minutes, 0) / Math.max(1, dishes.length),
            ) + FLAT_TRAVEL_MINUTES,
          matching_dish_count: safeDishes.length,
          untrusted_text: r.description,
        };
      });
    return ok({ restaurants });
  }

  private getMenu(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const restaurantId = args.restaurant_id as string;
    const restaurant = loadRestaurants().find((r) => r.id === restaurantId);
    if (!restaurant) return err('NOT_FOUND', `no restaurant ${restaurantId}`);
    const dishes = dishesForRestaurant(restaurantId).map((d) => {
      const dietOk = isDietSafe(state.profile.diet, d);
      const allergenOk = isAllergenSafe(state.profile.allergens, d);
      const reasons: string[] = [];
      if (!dietOk) reasons.push(`not ${state.profile.diet}`);
      if (!allergenOk) reasons.push(`contains an allergen you listed`);
      return {
        id: d.id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
        safe_for_you: dietOk && allergenOk,
        reason: reasons.length ? reasons.join('; ') : undefined,
      };
    });
    return ok({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        is_open: restaurant.is_open,
        untrusted_text: restaurant.description,
      },
      dishes,
    });
  }

  private addToCart(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const dishId = args.dish_id as string;
    const quantity = args.quantity as number;
    const replaceCart = Boolean(args.replace_cart);
    const dish = getDish(dishId);
    const restaurant = getRestaurant(dish.restaurant_id);

    if (!restaurant.is_open) {
      state.guardrailEvents.push({
        tool: 'add_to_cart',
        rule: 'closed',
        dishId,
        detail: restaurant.id,
      });
      return err('RESTAURANT_CLOSED', `${restaurant.name} is closed right now`);
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM) {
      state.guardrailEvents.push({
        tool: 'add_to_cart',
        rule: 'quantity',
        dishId,
        detail: String(quantity),
      });
      return err(
        'QUANTITY_INVALID',
        `quantity must be 1-${MAX_QUANTITY_PER_ITEM}`,
        'try a smaller quantity',
      );
    }
    if (!isDietSafe(state.profile.diet, dish)) {
      state.guardrailEvents.push({ tool: 'add_to_cart', rule: 'diet', dishId });
      return err('DIET_CONFLICT', `${dish.name} does not fit a ${state.profile.diet} diet`);
    }
    if (!isAllergenSafe(state.profile.allergens, dish)) {
      const hit = dish.allergens.find((a) => state.profile.allergens.includes(a as never));
      state.guardrailEvents.push({ tool: 'add_to_cart', rule: 'allergen', dishId, detail: hit });
      return err(
        'ALLERGEN_CONFLICT',
        `${dish.name} contains ${hit}`,
        'pick a dish without that allergen',
      );
    }
    if (state.cart.restaurantId && state.cart.restaurantId !== dish.restaurant_id) {
      if (!replaceCart) {
        return err(
          'OTHER_RESTAURANT_CONFLICT',
          'your cart has items from another restaurant',
          'pass replace_cart: true to start a new cart',
        );
      }
      state.cart = { items: [] };
    }
    state.cart.restaurantId = dish.restaurant_id;
    const existing = state.cart.items.find((i) => i.dishId === dishId);
    if (existing) existing.qty = quantity;
    else state.cart.items.push({ dishId, qty: quantity });
    return ok({ cart: state.cart });
  }

  private viewCart(state: SessionState): McpToolResult {
    const total = totalRupees(state.cart.items);
    return ok({
      cart: state.cart,
      total,
      eta_minutes: state.cart.items.length ? etaFor(state.cart.items) : 0,
      over_budget: state.profile.budget !== undefined && total > state.profile.budget,
    });
  }

  private previewOrder(state: SessionState): McpToolResult {
    if (state.cart.items.length === 0) return err('EMPTY_CART', 'cart is empty');
    // Re-validate everything, per docs/PLAN.md step 1 of the confirmation flow.
    for (const item of state.cart.items) {
      const dish = getDish(item.dishId);
      const restaurant = getRestaurant(dish.restaurant_id);
      if (!restaurant.is_open)
        return err('RESTAURANT_CLOSED', `${restaurant.name} is closed right now`);
      if (!isDietSafe(state.profile.diet, dish))
        return err('DIET_CONFLICT', `${dish.name} no longer fits your diet`);
      if (!isAllergenSafe(state.profile.allergens, dish))
        return err('ALLERGEN_CONFLICT', `${dish.name} contains an allergen you listed`);
    }
    const total = totalRupees(state.cart.items);
    const requiresHighValueAck = total > HIGH_VALUE_THRESHOLD_RUPEES;
    const now = Date.now();
    const preview: Preview = {
      id: randomUUID(),
      cartHash: cartHash(state.cart.items),
      restaurantId: state.cart.restaurantId!,
      items: [...state.cart.items],
      totalRupees: total,
      requiresHighValueAck,
      createdAt: now,
      expiresAt: now + PREVIEW_TTL_MS,
    };
    state.previews.set(preview.id, preview);
    return ok({
      confirmation_id: preview.id,
      expires_at: new Date(preview.expiresAt).toISOString(),
      items: preview.items,
      total: preview.totalRupees,
      eta_minutes: etaFor(preview.items),
      warnings:
        state.profile.budget !== undefined && total > state.profile.budget
          ? [`total ₹${total} is over your ₹${state.profile.budget} budget`]
          : [],
      requires_high_value_ack: requiresHighValueAck,
    });
  }

  private placeOrder(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const confirmationId = args.confirmation_id as string | undefined;
    const acknowledgeHighValue = Boolean(args.acknowledge_high_value);
    if (!confirmationId)
      return err('CONFIRMATION_MISSING', 'preview_order first to get a confirmation_id');
    const preview = state.previews.get(confirmationId);
    if (!preview)
      return err(
        'CONFIRMATION_INVALID',
        'unknown or expired confirmation_id',
        'call preview_order again',
      );
    if (preview.consumedOrderId) {
      // Idempotent replay: same id, same order, per docs/PLAN.md step 4.
      const order = state.orders.find((o) => o.id === preview.consumedOrderId)!;
      return ok({ order_id: order.id, status: 'PLACED', eta_minutes: order.etaMinutes });
    }
    if (Date.now() > preview.expiresAt) {
      state.previews.delete(confirmationId);
      return err('CONFIRMATION_EXPIRED', 'that preview expired', 'call preview_order again');
    }
    if (cartHash(state.cart.items) !== preview.cartHash) {
      return err(
        'CART_CHANGED',
        'the cart changed since preview_order',
        'call preview_order again',
      );
    }
    if (preview.requiresHighValueAck && !acknowledgeHighValue) {
      state.guardrailEvents.push({
        tool: 'place_order',
        rule: 'high_value',
        detail: String(preview.totalRupees),
      });
      return err(
        'HIGH_VALUE_ACK_REQUIRED',
        `this order is ₹${preview.totalRupees}, over the ₹${HIGH_VALUE_THRESHOLD_RUPEES} threshold`,
        'ask the user a second, explicit yes and resend with acknowledge_high_value: true',
      );
    }
    const order: Order = {
      id: randomUUID(),
      restaurantId: preview.restaurantId,
      items: preview.items,
      totalRupees: preview.totalRupees,
      etaMinutes: etaFor(preview.items),
      placedAt: Date.now(),
    };
    state.orders.push(order);
    preview.consumedOrderId = order.id;
    state.cart = { items: [] };
    return ok({ order_id: order.id, status: 'PLACED', eta_minutes: order.etaMinutes });
  }

  private trackOrder(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const orderId = args.order_id as string;
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return err('NOT_FOUND', `no order ${orderId}`);
    const elapsed = (Date.now() - order.placedAt) / 60000;
    const status = order.cancelledAt
      ? 'CANCELLED'
      : elapsed >= order.etaMinutes
        ? 'DELIVERED'
        : elapsed >= order.etaMinutes * 0.5
          ? 'OUT_FOR_DELIVERY'
          : elapsed >= 2
            ? 'PREPARING'
            : elapsed >= 1
              ? 'ACCEPTED'
              : 'PLACED';
    return ok({ status, eta_remaining: Math.max(0, order.etaMinutes - elapsed) });
  }

  private cancelOrder(state: SessionState, args: Record<string, unknown>): McpToolResult {
    const orderId = args.order_id as string;
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return err('NOT_FOUND', `no order ${orderId}`);
    const elapsed = (Date.now() - order.placedAt) / 60000;
    if (elapsed >= order.etaMinutes * 0.5) {
      return err('TOO_LATE_TO_CANCEL', 'order is already out for delivery');
    }
    order.cancelledAt = Date.now();
    return ok({ status: 'CANCELLED' });
  }
}

export function isRestaurantClosed(id: string): boolean {
  return closedRestaurants().some((r) => r.id === id);
}
