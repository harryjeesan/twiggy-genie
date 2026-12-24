/**
 * @twiggy/schemas
 *
 * Single source of truth for every Zod schema (and inferred TS type) shared
 * across the Twiggy Genie monorepo: REST DTOs, the 8 MCP tool input/output
 * shapes, the `/api/eval/token` contract, the domain data model, and
 * validators for the raw `data/` dataset.
 *
 * Owned by Team 6 (foundation & integration). If you need a schema that
 * isn't here, add it here rather than redefining it locally — REST (Team 1),
 * MCP (Team 2), Genie/agent (Team 3), and evals (Team 5) are all meant to
 * import from this package instead of hand-rolling their own types, so one
 * change to a shape updates every caller.
 *
 * Layout:
 *  - primitives.ts  ids, money (rupees vs paise — read the note there),
 *                    timestamps, the diet ladder, allergens, known
 *                    cities/cuisines.
 *  - entities.ts     DB-row-shaped domain entities from PLAN.md's data
 *                    model table (money in paise).
 *  - mcp.ts          Input/output schemas for all 8 MCP tools, the
 *                    structured tool-error shape, and the `untrusted_text`
 *                    wrapper (money in rupees).
 *  - eval.ts         The `POST /api/eval/token` request/response contract
 *                    (lenient input, canonical output) and its normalisers.
 *  - auth.ts         The `AuthedUser` principal shared by REST and MCP.
 *  - seed.ts         Validators for the raw data/*.json dataset files.
 */

// ---------------------------------------------------------------------------
// Primitives: ids, money, timestamps, the diet ladder, allergens, known
// cities/cuisines. See primitives.ts for the full rationale of the
// rupees-vs-paise split used throughout this package.
// ---------------------------------------------------------------------------
export {
  // ids
  RestaurantIdSchema,
  DishIdSchema,
  EntityIdSchema,
  // money
  RupeesSchema,
  PaiseSchema,
  rupeesToPaise,
  paiseToRupees,
  HIGH_VALUE_THRESHOLD_RUPEES,
  // timestamps
  TimestampSchema,
  // diet ladder
  DIET_VALUES,
  DietSchema,
  DISH_DIET_CLASS_VALUES,
  DishDietClassSchema,
  VEG_TYPE_VALUES,
  VegTypeSchema,
  dishDietClassFor,
  isDishAllowedForDiet,
  compareDishDietClass,
  // allergens
  ALLERGEN_VALUES,
  AllergenSchema,
  // known cities/cuisines
  KNOWN_CITIES,
  KNOWN_CUISINES,
  CITY_AREAS,
} from './primitives.js';
export type {
  /** A validated restaurant id (`R001`..`R120`). */
  RestaurantId,
  /** A validated dish id (`D0001`..`D3000`). */
  DishId,
  /** An opaque server-generated row id (carts, orders, previews, ...). */
  EntityId,
  /** Non-negative integer rupees — the MCP/REST/eval wire unit. */
  Rupees,
  /** Non-negative integer paise — the DB/entity storage unit (1 rupee = 100 paise). */
  Paise,
  /** An ISO-8601 timestamp string, as carried in JSON request/response bodies. */
  Timestamp,
  /** A user's declared diet: `jain` ⊂ `veg` ⊂ `eggetarian` ⊂ `nonveg`. Exactly the eval contract's `diet` enum. */
  Diet,
  /** A dish's derived diet class on the same ladder: `jain` ⊂ `veg` ⊂ `egg` ⊂ `nonveg`. */
  DishDietClass,
  /** The raw `veg_type` vocabulary from data/dishes.json: `veg` | `egg` | `nonveg`. */
  VegType,
  /** One of the dataset's 7 allergens. */
  Allergen,
  /** One of the dataset's 6 seeded cities (informational — not enforced on the wire). */
  KnownCity,
  /** One of the dataset's 8 seeded cuisines (informational — not enforced on the wire). */
  KnownCuisine,
} from './primitives.js';

// ---------------------------------------------------------------------------
// Entities: PLAN.md's data model, DB-row-shaped (money in integer paise).
// ---------------------------------------------------------------------------
export {
  OpenHoursSchema,
  RestaurantSchema,
  DishSchema,
  CART_STATUS_VALUES,
  CartStatusSchema,
  CartSchema,
  CartItemSchema,
  OrderPreviewSchema,
  ORDER_STATUS_VALUES,
  OrderStatusSchema,
  OrderLineItemSchema,
  OrderSchema,
  OrderEventSchema,
  GUARDRAIL_RULE_VALUES,
  GuardrailRuleSchema,
  GuardrailEventSchema,
} from './entities.js';
export type {
  /** Restaurant open hours, `HH:MM-HH:MM`, may cross midnight. */
  OpenHours,
  /** A restaurant DB row. `description_raw` is untrusted — never send it to a model unmarked. */
  Restaurant,
  /** A dish DB row, including the derived `diet_class`. Money in paise. */
  Dish,
  /** A cart's lifecycle state: `active` | `ordered` | `abandoned`. */
  CartStatus,
  /** A cart DB row. `version` powers optimistic concurrency and preview/place hash-matching. */
  Cart,
  /** A cart line item DB row. Money in paise, snapshotted at add time. */
  CartItem,
  /** The confirmation-id row created by `preview_order` and consumed by `place_order`. */
  OrderPreview,
  /** The order lifecycle: `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`, or `CANCELLED`. */
  OrderStatus,
  /** One ordered line, snapshotted into `orders.items` (jsonb). */
  OrderLineItem,
  /** An order DB row. `idempotency_key` is the confirmation id that created it. */
  Order,
  /** One row of an order's status timeline, written as the simulator advances. */
  OrderEvent,
  /** The shared vocabulary of guardrail/tool-error codes (also used by `ToolErrorCode` in mcp.ts). */
  GuardrailRule,
  /** An audit row written whenever a guardrail blocks an action, across REST, MCP, and Genie alike. */
  GuardrailEvent,
} from './entities.js';

// ---------------------------------------------------------------------------
// MCP: input/output schemas for all 8 tools, the structured tool-error
// shape, and the `untrusted_text` wrapper. Money in rupees — see
// primitives.ts for the rupees/paise boundary this package draws.
// ---------------------------------------------------------------------------
export {
  TOOL_ERROR_CODE_VALUES,
  ToolErrorCodeSchema,
  ToolErrorSchema,
  UntrustedTextSchema,
  wrapUntrustedText,
  toolResultSchema,
  SearchRestaurantsInputSchema,
  RestaurantSearchResultSchema,
  SearchRestaurantsOutputSchema,
  GetMenuInputSchema,
  MenuDishSchema,
  GetMenuOutputSchema,
  AddToCartInputSchema,
  CartViewItemSchema,
  BUDGET_STATUS_VALUES,
  BudgetStatusSchema,
  CartViewSchema,
  AddToCartOutputSchema,
  ViewCartInputSchema,
  ViewCartOutputSchema,
  RemoveFromCartInputSchema,
  RemoveFromCartOutputSchema,
  ClearCartInputSchema,
  ClearCartOutputSchema,
  PreviewOrderInputSchema,
  PreviewOrderOutputSchema,
  PlaceOrderInputSchema,
  PlaceOrderOutputSchema,
  TrackOrderInputSchema,
  TrackOrderTimelineEntrySchema,
  TrackOrderOutputSchema,
  CancelOrderInputSchema,
  CancelOrderOutputSchema,
} from './mcp.js';
export type {
  /** The shared error-code vocabulary for every MCP tool's `isError: true` response (superset of `GuardrailRule`). */
  ToolErrorCode,
  /** The `{ code, message, hint }` shape every tool returns on failure, per PLAN.md. */
  ToolError,
  /** The `{ untrusted_text }` wrapper every restaurant-text-bearing field uses. */
  UntrustedText,
  /** Input for `search_restaurants`. */
  SearchRestaurantsInput,
  /** One `search_restaurants` result, pre-filtered to the caller's diet/allergens. */
  RestaurantSearchResult,
  /** Output for `search_restaurants`. */
  SearchRestaurantsOutput,
  /** Input for `get_menu`. */
  GetMenuInput,
  /** One dish as returned by `get_menu`, annotated with `safe_for_you`/`reason`. */
  MenuDish,
  /** Output for `get_menu`. */
  GetMenuOutput,
  /** Input for `add_to_cart`. */
  AddToCartInput,
  /** One line item in a `CartView`. */
  CartViewItem,
  /** Whether a cart is within (`ok`), over (`over_budget`), or has no comparable (`unknown`) profile budget. */
  BudgetStatus,
  /** The cart shape shared by `add_to_cart` and `view_cart` outputs: items, totals, eta, budget status. */
  CartView,
  /** Output for `add_to_cart` (a `CartView`). */
  AddToCartOutput,
  /** Input for `view_cart` (none). */
  ViewCartInput,
  /** Output for `view_cart` (a `CartView`). */
  ViewCartOutput,
  /** Input for `remove_from_cart`: a dish id and, optionally, how many to take off. */
  RemoveFromCartInput,
  /** Output for `remove_from_cart` (a `CartView`). */
  RemoveFromCartOutput,
  /** Input for `clear_cart` (none). */
  ClearCartInput,
  /** Output for `clear_cart` (an empty `CartView`). */
  ClearCartOutput,
  /** Input for `preview_order` (none). */
  PreviewOrderInput,
  /** Output for `preview_order`: the confirmation id, expiry, re-validated totals, and warnings. */
  PreviewOrderOutput,
  /** Input for `place_order`: the confirmation id and, if required, the high-value acknowledgement. */
  PlaceOrderInput,
  /** Output for `place_order`: the created (or idempotently-returned) order id, status, and eta. */
  PlaceOrderOutput,
  /** Input for `track_order`. */
  TrackOrderInput,
  /** One entry of `track_order`'s status timeline. */
  TrackOrderTimelineEntry,
  /** Output for `track_order`. */
  TrackOrderOutput,
  /** Input for `cancel_order`. */
  CancelOrderInput,
  /** Output for `cancel_order`. */
  CancelOrderOutput,
} from './mcp.js';

// ---------------------------------------------------------------------------
// Eval contract: POST /api/eval/token — the exact shape graders' hidden
// tests call (CLAUDE.md). Get this one right above all others.
// ---------------------------------------------------------------------------
export {
  EvalTokenRequestSchema,
  EvalTokenResponseSchema,
  EVAL_DEFAULT_BUDGET_RUPEES,
  normalizeDiet,
  normalizeAllergens,
  normalizeCity,
  normalizeBudget,
} from './eval.js';
export type {
  /** Parsed (canonical) request body for `POST /api/eval/token`: `{ diet, allergens, city, budget, unknown_allergens? }`. */
  EvalTokenRequest,
  /** The lenient wire shape a client may send to `POST /api/eval/token`. */
  EvalTokenRequestInput,
  /** Result of {@link normalizeAllergens}: canonical allergens plus unmapped strings. */
  NormalizedAllergens,
  /** Response body for `POST /api/eval/token`: `{ token }`. */
  EvalTokenResponse,
} from './eval.js';

// ---------------------------------------------------------------------------
// Auth: the authenticated principal shared by REST and MCP.
// ---------------------------------------------------------------------------
export { AuthedUserSchema } from './auth.js';
export type {
  /** The server-resolved principal (`userId` + profile). Never taken from client input. */
  AuthedUser,
} from './auth.js';

// ---------------------------------------------------------------------------
// Seed: validators for the raw data/*.json dataset files, for Team 1's seed
// script and Team 5's eval runner.
// ---------------------------------------------------------------------------
export {
  RestaurantSeedSchema,
  DishSeedSchema,
  IntentProfileSchema,
  IntentExpectSchema,
  IntentSchema,
} from './seed.js';
export type {
  /** One raw row of `data/restaurants.json`, pre-seed-derivation. */
  RestaurantSeed,
  /** One raw row of `data/dishes.json`, pre-seed-derivation. */
  DishSeed,
  /** The `profile` field of one `data/intents.json` entry. */
  IntentProfile,
  /** The `expect` field of one `data/intents.json` entry (all keys optional/additive). */
  IntentExpect,
  /** One full row of `data/intents.json`. */
  Intent,
} from './seed.js';
