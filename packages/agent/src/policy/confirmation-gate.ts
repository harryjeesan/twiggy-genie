/**
 * The confirmation gate, enforced in code (not hoped for from the model).
 *
 * Rule (docs/PLAN.md, "Confirmation in the UI"):
 *   `place_order` may only run if (a) `preview_order` was called earlier in
 *   this conversation and returned the exact `confirmation_id` now being
 *   used, and (b) the user's most recent message is affirmative.
 *
 * `cancel_order` is gated the same way: the first call for an order only
 * records the request and returns CANCEL_CONFIRMATION_REQUIRED, so Genie asks
 * "Cancel order X?"; it runs only when a LATER user message confirms it.
 *
 * This is agent-side defense in depth. The real guardrail (single-use,
 * 5-minute expiry, cart-hash match) lives server-side in
 * `packages/domain` / the MCP server and is the actual source of truth;
 * this gate exists so that even a jailbroken or buggy model calling tools
 * through *this* package can never fire `place_order` without a human
 * having seen a preview and said yes, regardless of what the model claims.
 */
import type { ToolSet } from 'ai';
import type { CallToolJson } from '../mcp-client';
import { McpToolError } from '../tool-error';

export class ConfirmationGateBlockedError extends Error {
  readonly code = 'CONFIRMATION_GATE_BLOCKED';
  constructor(reason: string) {
    super(`place_order blocked by agent confirmation gate: ${reason}`);
    this.name = 'ConfirmationGateBlockedError';
  }
}

export interface ConfirmationGateState {
  /** Number of user messages seen so far; the current message is turn `userTurn`. */
  userTurn: number;
  /**
   * The most recent preview_order result shown to the user, if any, and the
   * user turn it was produced in. It can only be confirmed by a LATER user
   * message (`shownAtTurn < userTurn`), never in the turn that created it.
   */
  lastPreview?: {
    confirmationId: string;
    shownAt: number;
    shownAtTurn: number;
    /** What the preview contained (restaurant, items, total), to spot an identical re-preview. */
    fingerprint?: string;
  };
  /** The user's most recent chat message (raw text). */
  lastUserMessage?: string;
  /**
   * Set once a place_order attempt for this confirmation id came back
   * HIGH_VALUE_ACK_REQUIRED. A SECOND, separate affirmative message (a user
   * turn after `atTurn`) is required before `acknowledge_high_value: true`
   * is ever sent -- the first "yes" after a high-value preview only gets
   * this far, it never places the order (docs/PLAN.md: "Genie only sets it
   * after a second explicit yes").
   */
  awaitingHighValueAck?: { confirmationId: string; atTurn: number };
  /** A cancel_order request waiting for the user's confirmation in a later message. */
  pendingCancel?: { orderId: string; atTurn: number };
}

/**
 * Returned (as a tool error) on the first cancel_order call: Genie must ask
 * before cancelling. An McpToolError so the model sees structured
 * `{code, message, hint}` like any other tool error.
 */
/** Shown when cancelling an order the restaurant is already cooking (still allowed). */
export const PREPARING_CANCEL_WARNING =
  'The restaurant has started cooking it, so you may be charged.';

/** Statuses in which an order can still be cancelled (mirrors the server's rule). */
export const CANCELLABLE_STATUSES: ReadonlySet<string> = new Set([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
]);

/** The question Genie asks before cancelling, with the cooking warning while PREPARING. */
export function cancelQuestion(orderId: string, status?: string): string {
  const warning = status === 'PREPARING' ? ` ${PREPARING_CANCEL_WARNING}` : '';
  return `Cancel order ${orderId.slice(0, 8)}?${warning} Reply yes to confirm.`;
}

export class CancelConfirmationRequiredError extends McpToolError {
  constructor(orderId: string, status?: string) {
    super('cancel_order', {
      code: 'CANCEL_CONFIRMATION_REQUIRED',
      message: `Cancelling order ${orderId} needs the user's confirmation first.`,
      ...(status ? { status } : {}),
      hint: `Ask the user exactly: "${cancelQuestion(orderId, status)}" Then wait for their reply; call cancel_order again only after they confirm.`,
    });
    this.name = 'CancelConfirmationRequiredError';
  }
}

export function createConfirmationGateState(): ConfirmationGateState {
  return { userTurn: 0 };
}

/** Restaurant, items and total of a preview_order result, independent of its confirmation id. */
export function previewFingerprint(result: unknown): string | undefined {
  const r = result as
    | {
        restaurant_id?: unknown;
        total?: unknown;
        items?: Array<{ dish_id?: unknown; quantity?: unknown }>;
      }
    | undefined;
  if (!r || !Array.isArray(r.items) || typeof r.total !== 'number') return undefined;
  const items = r.items
    .map((i) => `${String(i.dish_id)}x${String(i.quantity)}`)
    .sort()
    .join(',');
  return `${String(r.restaurant_id ?? '')}|${items}|${r.total}`;
}

/**
 * Records a preview the user is about to see. Returns true when it is identical to the previous
 * preview AND the user already confirmed that one in this message: then it counts as already
 * seen, so a model that re-previews after the user's yes doesn't block its own place_order.
 * Anything different (cart changed) needs a fresh confirmation as usual.
 */
export function recordPreviewShown(
  state: ConfirmationGateState,
  confirmationId: string,
  fingerprint?: string,
): boolean {
  const previous = state.lastPreview;
  const alreadyConfirmed =
    !!previous &&
    !!fingerprint &&
    previous.fingerprint === fingerprint &&
    canPlaceOrder(state, previous.confirmationId).allowed;
  state.lastPreview = {
    confirmationId,
    shownAt: Date.now(),
    shownAtTurn: alreadyConfirmed ? previous.shownAtTurn : state.userTurn,
    fingerprint,
  };
  state.awaitingHighValueAck = undefined;
  return alreadyConfirmed;
}

export function recordUserMessage(state: ConfirmationGateState, text: string): void {
  state.userTurn += 1;
  state.lastUserMessage = text;
}

/** Call once an order is actually placed (or definitively abandoned) so a stray later "yes" can't reorder. */
export function clearPreview(state: ConfirmationGateState): void {
  state.lastPreview = undefined;
  state.awaitingHighValueAck = undefined;
}

export function markAwaitingHighValueAck(
  state: ConfirmationGateState,
  confirmationId: string,
): void {
  // Idempotent within a turn: a repeated HIGH_VALUE_ACK_REQUIRED for the same
  // id must not push the "second yes" requirement further out.
  if (state.awaitingHighValueAck?.confirmationId === confirmationId) return;
  state.awaitingHighValueAck = { confirmationId, atTurn: state.userTurn };
}

/**
 * True only when a high-value ack was requested for this confirmation id in
 * an EARLIER user turn and the CURRENT user message is a fresh yes.
 */
export function shouldAcknowledgeHighValue(
  state: ConfirmationGateState,
  confirmationId: string,
): boolean {
  const awaiting = state.awaitingHighValueAck;
  return (
    awaiting?.confirmationId === confirmationId &&
    awaiting.atTurn < state.userTurn &&
    isAffirmative(state.lastUserMessage)
  );
}

/**
 * A confirmation of a pending cancel: a plain yes ("yes", "haan"), a yes that
 * repeats the request ("yes cancel it"), or the request itself repeated
 * ("cancel it"). Negations ("no, don't cancel", "wait") are never a yes.
 */
export function isCancelConfirmation(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (/^cancel( it| the order| my order| order)?\W*$/i.test(trimmed)) return true;
  const withoutCancel = trimmed.replace(
    /\bcancel(led|lation)?\b( it| the order| my order| order)?/gi,
    ' ',
  );
  return isAffirmative(withoutCancel);
}

/** The cancel gate: true only if this order's cancel was requested in an EARLIER turn and is now confirmed. */
export function canCancelOrder(state: ConfirmationGateState, orderId: string): boolean {
  const pending = state.pendingCancel;
  return (
    pending?.orderId === orderId &&
    pending.atTurn < state.userTurn &&
    isCancelConfirmation(state.lastUserMessage)
  );
}

// ---- affirmative detection --------------------------------------------------

/**
 * Anything here anywhere in the message means "not a plain yes": a negation,
 * a hesitation, a question about the order, or an edit request ("yes but
 * change it to paneer", "sure, make it two"). Conservative on purpose: a
 * false "no" just means Genie asks again; a false "yes" places an order.
 */
const NEGATIVE_RE = new RegExp(
  String.raw`\b(no|nope|nah|not|never|don'?t|do not|didn'?t|won'?t|cancel|wait|hold|hang on|stop|later|change|changed|actually|but|instead|except|without|remove|replace|swap|switch|make it|add|also|another|more|less|extra|rather|hmm+|maybe|unsure|not sure|nahi|nahin|nai|mat|ruko|ruk|rehne do|baad mein|abhi nahi)\b`,
  'i',
);

const AFFIRMATIVE_RE = new RegExp(
  String.raw`\b(yes|yess+|yeah|yea|yep|yup|ya|yah|ok|okay|okk+|k|sure|confirm|confirmed|correct|right|go ahead|go for it|do it|proceed|sounds good|looks good|perfect|great|done|absolutely|definitely|please do|place (it|the order|my order|order)|order it|book it|haan|haa|han|haanji|haan ji|han ji|ji haan|ji|theek hai|thik hai|thiik hai|kar do|kardo|karo|chalega|chalo|bilkul|pakka)\b`,
  'i',
);

/** Max words in a confirmation; longer messages are treated as new requests, not a yes. */
const MAX_AFFIRMATIVE_WORDS = 10;

/**
 * Affirmative detection is intentionally conservative: ambiguous text is NOT
 * affirmative. A yes can appear anywhere in a short message ("ok yes place
 * it", "haan kar do", "yes please"), but any negation, hesitation, edit
 * request or question anywhere disqualifies it ("no, don't", "not yet",
 * "yes but change it to paneer", "ok what's the total?").
 */
export function isAffirmative(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('?')) return false;
  if (trimmed.split(/\s+/).length > MAX_AFFIRMATIVE_WORDS) return false;
  if (NEGATIVE_RE.test(trimmed)) return false;
  return AFFIRMATIVE_RE.test(trimmed);
}

export interface GateDecision {
  allowed: boolean;
  reason?: string;
}

export function canPlaceOrder(state: ConfirmationGateState, confirmationId: string): GateDecision {
  if (!state.lastPreview) {
    return {
      allowed: false,
      reason: 'no preview_order has been shown to the user yet in this conversation',
    };
  }
  if (state.lastPreview.confirmationId !== confirmationId) {
    return {
      allowed: false,
      reason: 'confirmation_id does not match the most recently shown preview',
    };
  }
  if (state.lastPreview.shownAtTurn >= state.userTurn) {
    return {
      allowed: false,
      reason:
        'the preview was created in this same turn; the user has not seen and confirmed it yet. ' +
        'Show it and ask the user to confirm. When they reply yes, call place_order with this ' +
        'confirmation_id directly; do not call preview_order again unless the cart changed.',
    };
  }
  if (!isAffirmative(state.lastUserMessage)) {
    return {
      allowed: false,
      reason: "the user's last message was not an explicit yes/confirmation",
    };
  }
  return { allowed: true };
}

type ExecutableTool = ToolSet[string] & {
  execute?: (input: unknown, options: unknown) => unknown;
};

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Returns a new ToolSet with the gate enforced inside the tools themselves,
 * so it holds for any model (this is what the LLM path runs through):
 *
 *  - `place_order`: runs `canPlaceOrder` BEFORE ever invoking the real tool
 *    (throws `ConfirmationGateBlockedError` otherwise). `acknowledge_high_value`
 *    is decided here, never by the model: it is stripped unless
 *    `shouldAcknowledgeHighValue` holds (a high-value ack was requested in an
 *    earlier turn AND this message is a fresh yes), and then forced true.
 *    A success clears the preview; HIGH_VALUE_ACK_REQUIRED arms the
 *    second-yes requirement.
 *  - `preview_order`: a successful result opens the gate for the NEXT turn
 *    (`recordPreviewShown`).
 *
 * Tools are expected to be normalized (`normalizeMcpTools`): `execute`
 * returns parsed data and throws an error carrying `code` on tool errors.
 */
/** Best effort: the order's status via track_order, or undefined if it can't be read. */
async function currentStatus(
  tools: ToolSet,
  orderId: string,
  options: unknown,
): Promise<string | undefined> {
  const track = tools.track_order as ExecutableTool | undefined;
  if (!track || typeof track.execute !== 'function') return undefined;
  try {
    const data = (await track.execute({ order_id: orderId }, options)) as { status?: unknown };
    return typeof data?.status === 'string' ? data.status : undefined;
  } catch {
    return undefined;
  }
}

export function withConfirmationGate(
  tools: ToolSet,
  gateState: ConfirmationGateState,
  // Kept for signature compatibility with `withGatedTools`; unused.
  _callTool?: (name: string, args?: Record<string, unknown>) => Promise<CallToolJson>,
): ToolSet {
  const out: ToolSet = { ...tools };

  const placeOrder = tools.place_order as ExecutableTool | undefined;
  if (placeOrder && typeof placeOrder.execute === 'function') {
    const originalExecute = placeOrder.execute.bind(placeOrder);
    out.place_order = {
      ...placeOrder,
      execute: async (
        input: { confirmation_id: string; acknowledge_high_value?: unknown },
        options: unknown,
      ) => {
        const confirmationId = input?.confirmation_id;
        const decision = canPlaceOrder(gateState, confirmationId);
        if (!decision.allowed) {
          // Thrown (not returned) so this is a hard stop regardless of how the
          // underlying AI SDK version surfaces tool execution errors back to
          // the model -- it is never silently treated as a successful order.
          throw new ConfirmationGateBlockedError(decision.reason ?? 'gate check failed');
        }
        const { acknowledge_high_value: _modelAck, ...rest } = input;
        const args = shouldAcknowledgeHighValue(gateState, confirmationId)
          ? { ...rest, acknowledge_high_value: true }
          : rest;
        try {
          const result = await originalExecute(args, options);
          clearPreview(gateState);
          return result;
        } catch (err) {
          if (errorCode(err) === 'HIGH_VALUE_ACK_REQUIRED') {
            markAwaitingHighValueAck(gateState, confirmationId);
          }
          throw err;
        }
      },
    } as unknown as ToolSet[string];
  }

  const cancelOrder = tools.cancel_order as ExecutableTool | undefined;
  if (cancelOrder && typeof cancelOrder.execute === 'function') {
    const originalExecute = cancelOrder.execute.bind(cancelOrder);
    out.cancel_order = {
      ...cancelOrder,
      execute: async (input: { order_id: string }, options: unknown) => {
        const orderId = String(input?.order_id ?? '');
        if (!canCancelOrder(gateState, orderId)) {
          const status = await currentStatus(tools, orderId, options);
          // Too late to cancel: let the server say so instead of asking a pointless question.
          if (status && !CANCELLABLE_STATUSES.has(status)) {
            gateState.pendingCancel = undefined;
            return originalExecute(input, options);
          }
          gateState.pendingCancel = { orderId, atTurn: gateState.userTurn };
          throw new CancelConfirmationRequiredError(orderId, status);
        }
        gateState.pendingCancel = undefined;
        return originalExecute(input, options);
      },
    } as unknown as ToolSet[string];
  }

  // Taking things off the cart means any preview shown earlier is for a different order: drop it,
  // so a later "yes" can't reach place_order until the new cart is previewed and confirmed.
  for (const name of ['remove_from_cart', 'clear_cart'] as const) {
    const tool = tools[name] as ExecutableTool | undefined;
    if (!tool || typeof tool.execute !== 'function') continue;
    const originalExecute = tool.execute.bind(tool);
    out[name] = {
      ...tool,
      execute: async (input: unknown, options: unknown) => {
        const result = await originalExecute(input, options);
        clearPreview(gateState);
        return result;
      },
    } as unknown as ToolSet[string];
  }

  const previewOrder = tools.preview_order as ExecutableTool | undefined;
  if (previewOrder && typeof previewOrder.execute === 'function') {
    const originalExecute = previewOrder.execute.bind(previewOrder);
    out.preview_order = {
      ...previewOrder,
      execute: async (input: unknown, options: unknown) => {
        const result = await originalExecute(input, options);
        const id = (result as { confirmation_id?: unknown } | undefined)?.confirmation_id;
        if (typeof id === 'string' && id) {
          const alreadyConfirmed = recordPreviewShown(gateState, id, previewFingerprint(result));
          if (alreadyConfirmed && result && typeof result === 'object') {
            return {
              ...result,
              note: 'The user already confirmed this exact order. Call place_order with this confirmation_id now; do not ask again.',
            };
          }
        }
        return result;
      },
    } as unknown as ToolSet[string];
  }

  return out;
}

/**
 * Builds the tool set offered to the model/stub FOR ONE TURN. Two layers:
 *
 *  1. `place_order` is wrapped (see `withConfirmationGate`) as a runtime
 *     backstop that re-checks the gate at call time.
 *  2. `place_order` is additionally OMITTED from the returned set entirely
 *     unless the gate was already open when the turn started (a preview
 *     shown in an earlier turn + the current user message is affirmative).
 *
 * Layer 2 means a model can never preview and self-confirm inside a single
 * turn: even if it calls `preview_order` mid-turn, the fresh confirmation
 * id it gets back is for a tool that isn't offered again until the NEXT
 * user message. Call this once per turn, before the turn starts, and keep
 * the result fixed for that whole turn (don't recompute mid-turn).
 */
export function buildAvailableTools(baseTools: ToolSet, gateState: ConfirmationGateState): ToolSet {
  const wrapped = withConfirmationGate(baseTools, gateState);
  const gateWasOpenAtTurnStart =
    gateState.lastPreview !== undefined &&
    canPlaceOrder(gateState, gateState.lastPreview.confirmationId).allowed;
  if (gateWasOpenAtTurnStart) return wrapped;
  const { place_order: _omit, ...rest } = wrapped;
  return rest;
}
