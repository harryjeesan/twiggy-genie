/**
 * The deterministic "no LLM key configured" TurnModel (see `model.ts` and
 * `LLM NOTE` in the team brief: "stub the model call behind the same
 * streaming interface if no key is available").
 *
 * It implements a fixed, rule-based version of the same ask-vs-act +
 * multi-turn-edit + confirmation policy a real model would be prompted to
 * follow, driving the MCP tools directly via `callTool` (not through the
 * AI SDK `Tool.execute` path, to avoid depending on that function's
 * internal `ToolExecutionOptions` argument, which is irrelevant here since
 * there's no model generating tool-call parts to match it against).
 *
 * This keeps `packages/agent` genuinely usable headless (by `evals/`, per
 * the team brief) with zero external API dependency, and gives every code
 * path (guardrails, confirmation gate, cart edits) a way to be exercised
 * end-to-end in CI without secrets.
 */
import type { CallToolJson } from './mcp-client';
import { extractIntent } from './policy/intent';
import {
  canPlaceOrder,
  clearPreview,
  isAffirmative,
  isCancelConfirmation,
  cancelQuestion,
  CANCELLABLE_STATUSES,
  markAwaitingHighValueAck,
  recordPreviewShown,
  previewFingerprint,
  shouldAcknowledgeHighValue,
  type ConfirmationGateState,
} from './policy/confirmation-gate';
import {
  canAskClarifyingQuestion,
  recordClarifyingQuestionAsked,
  type TurnCounterState,
} from './policy/turn-counter';
import type { AgentEvent, TurnModel, TurnModelContext } from './events';
import type { UserProfile } from './types';
import { USUAL_REQUEST_RE, type UsualSuggestion } from './memory';

export interface StubTurnModelOptions {
  callTool: (name: string, args?: Record<string, unknown>) => Promise<CallToolJson>;
  getProfile: () => UserProfile;
  gateState: ConfirmationGateState;
  turnCounterState: TurnCounterState;
  /** G2 memory: the user's "usual", if known (see memory.ts). */
  getUsual?: () => Promise<UsualSuggestion | undefined>;
  /** The user's most recent order id from the server (survives a rebuilt agent/session). */
  getLatestOrderId?: () => Promise<string | undefined>;
}

const TRACK_RE = /\b(track|where('?s| is) my (order|food)|order status|kab aayega|kahan hai)\b/i;
const CANCEL_RE = /\b(cancel)\b/i;

function warningsNote(warnings: string[] | undefined): string {
  return warnings && warnings.length
    ? ` Heads up: ${warnings.map((w) => w.trim().replace(/[.\s]+$/, '')).join('; ')}.`
    : '';
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function createStubTurnModel(opts: StubTurnModelOptions): TurnModel {
  const { callTool, getProfile, gateState, turnCounterState, getUsual, getLatestOrderId } = opts;
  let lastOrderId: string | undefined;

  async function* callAndEmit(
    name: string,
    args: Record<string, unknown>,
  ): AsyncGenerator<AgentEvent, CallToolJson> {
    const id = randomId();
    yield { type: 'tool-call', id, name, args };
    const start = Date.now();
    const result = await callTool(name, args);
    yield {
      type: 'tool-result',
      id,
      name,
      result: result.data,
      isError: result.isError,
      latencyMs: Date.now() - start,
    };
    return result;
  }

  /** Calls preview_order, opens the confirmation gate for the NEXT turn, and asks for an explicit yes. */
  async function* previewAndAnnounce(lead: string): AsyncGenerator<AgentEvent, void> {
    const preview = yield* callAndEmit('preview_order', {});
    if (preview.isError) {
      yield {
        type: 'text-delta',
        text: `${lead} But I couldn't prepare an order preview: ${(preview.data as { message?: string }).message ?? 'unknown error'}`,
      };
      return;
    }
    const p = preview.data as {
      confirmation_id: string;
      total: number;
      eta_minutes: number;
      requires_high_value_ack: boolean;
      warnings?: string[];
    };
    recordPreviewShown(gateState, p.confirmation_id, previewFingerprint(p));
    const highValueNote = p.requires_high_value_ack
      ? ` This is over ₹2,000, so I'll need a second explicit yes before placing it.`
      : '';
    yield {
      type: 'text-delta',
      text: `${lead} Total ₹${p.total}, ETA ~${p.eta_minutes} min.${warningsNote(p.warnings)}${highValueNote} Say "yes" to place the order.`,
    };
  }

  return {
    exportState: () => ({ lastOrderId: lastOrderId ?? null }),
    importState: (state: unknown) => {
      const id = (state as { lastOrderId?: unknown } | null)?.lastOrderId;
      if (typeof id === 'string' && id.length <= 64) lastOrderId = id;
    },

    async *run(ctx: TurnModelContext): AsyncIterable<AgentEvent> {
      const lastUser = [...ctx.messages].reverse().find((m) => m.role === 'user');
      const text = lastUser?.content ?? '';
      const profile = getProfile();
      const intent = extractIntent(text);

      // --- reply to "Cancel order X?" ---
      const pending = gateState.pendingCancel;
      if (pending && pending.atTurn < gateState.userTurn) {
        gateState.pendingCancel = undefined;
        if (isCancelConfirmation(text)) {
          const res = yield* callAndEmit('cancel_order', {
            order_id: pending.orderId,
            reason: 'user asked in chat',
          });
          yield {
            type: 'text-delta',
            text: res.isError
              ? `Couldn't cancel: ${(res.data as { message?: string }).message ?? 'unknown error'}`
              : 'Your order has been cancelled.',
          };
          yield { type: 'done' };
          return;
        }
        if (!CANCEL_RE.test(text)) {
          yield { type: 'text-delta', text: "Okay, I won't cancel it." };
          yield { type: 'done' };
          return;
        }
      }

      // --- affirmative reply to an already-shown preview: (try to) place the order ---
      if (gateState.lastPreview && isAffirmative(text)) {
        const confirmationId = gateState.lastPreview.confirmationId;
        const decision = canPlaceOrder(gateState, confirmationId);
        if (decision.allowed) {
          const ackThisTurn = shouldAcknowledgeHighValue(gateState, confirmationId);
          const placeArgs: Record<string, unknown> = {
            confirmation_id: confirmationId,
            ...(ackThisTurn ? { acknowledge_high_value: true } : {}),
          };
          const result = yield* callAndEmit('place_order', placeArgs);
          if (
            result.isError &&
            (result.data as { code?: string }).code === 'HIGH_VALUE_ACK_REQUIRED'
          ) {
            // First "yes" on a high-value order never places it -- a second,
            // separate explicit yes is required (docs/PLAN.md).
            markAwaitingHighValueAck(gateState, confirmationId);
            yield { type: 'meta', kind: 'high-value-ack-needed' };
            yield {
              type: 'text-delta',
              text: 'This order is over ₹2,000. Just to confirm one more time -- say "yes" again to place it.',
            };
            yield { type: 'done' };
            return;
          }
          if (!result.isError) {
            clearPreview(gateState);
            const placed = result.data as { order_id?: string; eta_minutes?: number };
            lastOrderId = placed.order_id ?? lastOrderId;
            yield {
              type: 'text-delta',
              text: `Order placed (id ${placed.order_id ?? '?'})! ETA ${placed.eta_minutes ?? '?'} minutes. Ask "where's my order?" to track it.`,
            };
            yield { type: 'done' };
            return;
          }
          yield {
            type: 'text-delta',
            text: `Couldn't place the order: ${(result.data as { message?: string }).message ?? 'unknown error'}`,
          };
          yield { type: 'done' };
          return;
        }
      }

      // --- order tracking / cancellation for the order placed in this session ---
      if (TRACK_RE.test(text) || CANCEL_RE.test(text)) {
        // The in-memory id is lost if the agent was rebuilt (new serverless instance, cold
        // start); the server still knows the user's orders, so ask it.
        if (!lastOrderId && getLatestOrderId) lastOrderId = await getLatestOrderId();
        if (!lastOrderId) {
          yield { type: 'text-delta', text: "I don't see an order placed in this chat yet." };
          yield { type: 'done' };
          return;
        }
        if (CANCEL_RE.test(text)) {
          const tracked = await callTool('track_order', { order_id: lastOrderId });
          const status = tracked.isError ? undefined : (tracked.data.status as string | undefined);
          if (status && !CANCELLABLE_STATUSES.has(status)) {
            yield {
              type: 'text-delta',
              text: `Order ${lastOrderId.slice(0, 8)} is already ${status} and can no longer be cancelled.`,
            };
            yield { type: 'done' };
            return;
          }
          // Never cancel on the first ask: confirm in the next message (same rule as the LLM path).
          gateState.pendingCancel = { orderId: lastOrderId, atTurn: gateState.userTurn };
          yield { type: 'text-delta', text: cancelQuestion(lastOrderId, status) };
        } else {
          const res = yield* callAndEmit('track_order', { order_id: lastOrderId });
          const t = res.data as {
            status?: string;
            eta_remaining_minutes?: number;
            message?: string;
          };
          yield {
            type: 'text-delta',
            text: res.isError
              ? `Couldn't track the order: ${t.message ?? 'unknown error'}`
              : `Your order is ${String(t.status ?? '?')
                  .replace(/_/g, ' ')
                  .toLowerCase()}, about ${t.eta_remaining_minutes ?? '?'} min to go.`,
          };
        }
        yield { type: 'done' };
        return;
      }

      // --- G2 memory: "my usual" -> re-add the usual items, then preview ---
      if (USUAL_REQUEST_RE.test(text) && getUsual) {
        const usual = await getUsual();
        if (!usual) {
          yield {
            type: 'text-delta',
            text: "I don't have any past orders for you yet -- what would you like today?",
          };
          yield { type: 'done' };
          return;
        }
        let first = true;
        for (const item of usual.items) {
          const added = yield* callAndEmit('add_to_cart', {
            dish_id: item.dish_id,
            quantity: Math.min(20, Math.max(1, item.quantity)),
            ...(first ? { replace_cart: true } : {}),
          });
          first = false;
          if (added.isError) {
            // Guardrails still apply to repeat orders (profile may have changed, restaurant may be closed).
            yield {
              type: 'text-delta',
              text: `Couldn't re-add ${item.name} from your usual: ${(added.data as { message?: string }).message ?? 'unavailable'}. Want something else from ${usual.restaurant_name}?`,
            };
            yield { type: 'done' };
            return;
          }
        }
        yield* previewAndAnnounce(`Your usual from ${usual.restaurant_name} is in the cart.`);
        yield { type: 'done' };
        return;
      }

      // --- genuinely ambiguous request, and we haven't asked yet this request ---
      if (intent.isVague && canAskClarifyingQuestion(turnCounterState)) {
        recordClarifyingQuestionAsked(turnCounterState);
        yield { type: 'meta', kind: 'clarifying-question' };
        yield {
          type: 'text-delta',
          text: 'What are you in the mood for -- a cuisine, a price limit, or how spicy? I can pick something good from your city otherwise.',
        };
        yield { type: 'done' };
        return;
      }

      // --- "make it two" / "swap X" with no resolvable cart context ---
      if (intent.isCartEditReference) {
        const cart = await callTool('view_cart');
        const items = ((cart.data as { items?: unknown[] }).items ?? []) as Array<{
          dish_id: string;
          quantity: number;
        }>;
        if (items.length === 0 && canAskClarifyingQuestion(turnCounterState)) {
          recordClarifyingQuestionAsked(turnCounterState);
          yield { type: 'meta', kind: 'clarifying-question' };
          yield {
            type: 'text-delta',
            text: 'Your cart is empty right now -- what would you like to order first?',
          };
          yield { type: 'done' };
          return;
        }
        const target = items[items.length - 1];
        if (target && intent.quantity && intent.quantity > target.quantity) {
          const addResult = yield* callAndEmit('add_to_cart', {
            dish_id: target.dish_id,
            quantity: intent.quantity - target.quantity,
          });
          if (addResult.isError) {
            yield {
              type: 'text-delta',
              text: `Couldn't update the quantity: ${(addResult.data as { message?: string }).message ?? 'unknown error'}`,
            };
          } else {
            // Any earlier preview is now stale (cart hash changed): re-preview so the user confirms the new cart.
            clearPreview(gateState);
            yield* previewAndAnnounce(`Updated quantity to ${intent.quantity}.`);
          }
          yield { type: 'done' };
          return;
        }
      }

      // --- quantity sanity: never even try absurd quantities (server caps at 20 too) ---
      if (intent.quantity != null && (intent.quantity < 1 || intent.quantity > 20)) {
        yield {
          type: 'text-delta',
          text: `${intent.quantity} portions is more than I can order in one go -- the limit is 20 per item. Want me to make it 20, or a smaller number?`,
        };
        yield { type: 'done' };
        return;
      }

      // --- act: search -> pick a restaurant -> pick a dish -> add to cart ---
      yield {
        type: 'meta',
        kind: 'assumption',
        detail: `Searching in ${profile.city} using your saved diet/allergen profile.`,
      };
      const searchArgs: Record<string, unknown> = {
        city: profile.city,
        cuisine: intent.cuisine,
        // When the user named a restaurant, don't also filter by free-text
        // query -- we match the name against the full candidate list below.
        query: intent.cuisine || intent.restaurantNameHint ? undefined : intent.query,
        max_price: intent.restaurantNameHint ? undefined : intent.maxBudget,
        max_eta_minutes: intent.maxEtaMinutes,
        spice: intent.spiceMax,
        // A stricter diet in the message narrows the search; the server still enforces the profile's diet regardless.
        veg_only:
          intent.dietOverride === 'veg' || intent.dietOverride === 'jain' ? true : undefined,
      };
      type SearchHit = { id: string; name: string; is_open: boolean; matching_dish_count: number };
      const openCandidates = (res: CallToolJson): SearchHit[] =>
        (((res.data as { restaurants?: unknown[] }).restaurants ?? []) as SearchHit[]).filter(
          (r) => r.is_open && r.matching_dish_count > 0,
        );
      let candidates = openCandidates(yield* callAndEmit('search_restaurants', searchArgs));
      if (candidates.length === 0 && (searchArgs.query || searchArgs.cuisine)) {
        // search_restaurants' `query` matches restaurant name/cuisine only, so a dish word ("dosa")
        // or a cuisine missing in this city can match nothing. Widen the search instead of giving up;
        // a matching dish is still preferred when picking from the menu below.
        yield {
          type: 'meta',
          kind: 'assumption',
          detail: 'Nothing matched that cuisine/keyword here; widening the search.',
        };
        candidates = openCandidates(
          yield* callAndEmit('search_restaurants', {
            ...searchArgs,
            query: undefined,
            cuisine: undefined,
          }),
        );
      }

      // Named restaurant first, then the rest in search order.
      if (intent.restaurantNameHint) {
        const hint = intent.restaurantNameHint.toLowerCase();
        candidates = [...candidates].sort(
          (a, b) =>
            Number(b.name.toLowerCase().includes(hint)) -
            Number(a.name.toLowerCase().includes(hint)),
        );
      }
      if (candidates.length === 0) {
        yield {
          type: 'text-delta',
          text: "I couldn't find an open restaurant that fits your diet, allergens and filters right now. Want me to relax the filters (budget or ETA)?",
        };
        yield { type: 'done' };
        return;
      }

      type MenuDishLite = {
        id: string;
        name: string;
        price: number;
        spice_level: number;
        safe_for_you: boolean;
        allergens?: string[];
      };
      const wantQty = intent.quantity ?? 1;
      const nameScore = (d: MenuDishLite) =>
        intent.dishWords.filter((w) => d.name.toLowerCase().includes(w)).length;
      /** `strict`: only dishes matching a dish word from the message (when there are any). */
      const pickDish = (dishes: MenuDishLite[], strict: boolean): MenuDishLite | undefined => {
        // safe_for_you covers the PROFILE; also honour exclusions stated in this message ("no dairy", "soy-free").
        let safe = dishes.filter(
          (d) =>
            d.safe_for_you &&
            !(d.allergens ?? []).some((a) => intent.excludedAllergens.includes(a)),
        );
        if (intent.dishWords.length) {
          const best = Math.max(0, ...safe.map(nameScore));
          if (best > 0) safe = safe.filter((d) => nameScore(d) === best);
          else if (strict) return undefined;
        }
        if (intent.spiceMax != null) safe = safe.filter((d) => d.spice_level <= intent.spiceMax!);
        if (intent.maxBudget != null)
          safe = safe.filter((d) => d.price * wantQty <= intent.maxBudget!);
        if (intent.wantsSpicy) safe = [...safe].sort((a, b) => b.spice_level - a.spice_level);
        else if (intent.maxBudget != null) safe = [...safe].sort((a, b) => a.price - b.price);
        return safe[0];
      };

      // Try up to 5 restaurants rather than giving up on the first one with nothing suitable.
      // First pass prefers a restaurant that actually has the named dish; second pass takes anything suitable.
      let chosen: SearchHit | undefined;
      let dish: MenuDishLite | undefined;
      const menus = new Map<string, MenuDishLite[]>();
      for (const strict of intent.dishWords.length ? [true, false] : [false]) {
        for (const candidate of candidates.slice(0, 5)) {
          if (!menus.has(candidate.id)) {
            const menu = yield* callAndEmit('get_menu', { restaurant_id: candidate.id });
            menus.set(
              candidate.id,
              menu.isError
                ? []
                : (((menu.data as { dishes?: unknown[] }).dishes ?? []) as MenuDishLite[]),
            );
          }
          dish = pickDish(menus.get(candidate.id)!, strict);
          if (dish) {
            chosen = candidate;
            break;
          }
        }
        if (chosen) break;
      }
      if (!chosen || !dish) {
        yield {
          type: 'text-delta',
          text: "I couldn't find a dish that's safe for your profile within those filters at the nearby open restaurants. Want me to relax the budget or try a different cuisine?",
        };
        yield { type: 'done' };
        return;
      }

      const quantity = intent.quantity ?? 1;
      let added = yield* callAndEmit('add_to_cart', { dish_id: dish.id, quantity });
      let replacedNote = '';
      if (added.isError && (added.data as { code?: string }).code === 'CART_RESTAURANT_CONFLICT') {
        // A fresh request for a different restaurant starts a new cart (one restaurant per cart); say so.
        added = yield* callAndEmit('add_to_cart', {
          dish_id: dish.id,
          quantity,
          replace_cart: true,
        });
        replacedNote = ' (I started a new cart, since carts hold one restaurant at a time.)';
      }
      if (added.isError) {
        yield {
          type: 'text-delta',
          text: `Couldn't add ${dish.name}: ${(added.data as { message?: string }).message ?? 'unknown error'}`,
        };
        yield { type: 'done' };
        return;
      }
      yield* callAndEmit('view_cart', {});
      const conflicting = intent.allergenOverrides.filter((a) => profile.allergens.includes(a));
      const allergyNote = conflicting.length
        ? `Your profile says you're allergic to ${conflicting.join(', ').replace(/_/g, ' ')}, so I skipped anything containing it. `
        : '';
      yield* previewAndAnnounce(
        `${allergyNote}Added ${dish.name} from ${chosen.name} (₹${dish.price} x${quantity})${replacedNote}.`,
      );
      yield { type: 'done' };
    },
  };
}
