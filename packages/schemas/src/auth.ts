// The authenticated principal shared by REST and MCP (audit L2: it used to be
// defined twice, in apps/server/src/rest/lib/types.ts and
// apps/server/src/mcp/domain/types.ts).
import { z } from 'zod';
import { DietSchema, EntityIdSchema, RupeesSchema } from './primitives.js';

/**
 * The authenticated principal, resolved server-side from the bearer token.
 * Never accepted from a request body or tool argument, so a caller (or a
 * model) cannot act as another user. Shape: the eval-token profile (diet,
 * allergens, city, budget) plus the server-assigned user id.
 */
export const AuthedUserSchema = z.object({
  userId: EntityIdSchema,
  diet: DietSchema,
  /** Canonical allergens plus any unknown names a user declared (these fail closed). */
  allergens: z.array(z.string()),
  city: z.string(),
  /** Rupees. Soft budget used for warnings (view_cart/preview), distinct from
   *  the hard ₹2,000 high-value ack gate (HIGH_VALUE_THRESHOLD_RUPEES). */
  budget: RupeesSchema,
  /** The bearer token this request used, so "your tokens" can mark it and refuse to revoke it. */
  tokenId: EntityIdSchema.optional(),
});
export type AuthedUser = z.infer<typeof AuthedUserSchema>;
