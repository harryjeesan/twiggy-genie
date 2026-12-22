import { Hono } from 'hono';
import { z } from 'zod';
import { createRepository } from '@twiggy/db';
import { AddToCartInputSchema } from '@twiggy/schemas';
import { requireAuth } from '../lib/auth.js';
import { resolveNow } from '../lib/clock.js';
import { ServiceError, statusForCode } from '../lib/errors.js';
import { addToCart, removeCartItem, updateCartItem, viewCart } from '../lib/service.js';

export const cartRouter = new Hono();
cartRouter.use('*', requireAuth);

function handleServiceError(err: unknown) {
  if (err instanceof ServiceError) {
    return {
      body: { code: err.code, message: err.message, hint: err.hint },
      status: statusForCode(err.code),
    };
  }
  throw err;
}

cartRouter.get('/', async (c) => {
  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await viewCart(repo, user));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

cartRouter.post('/items', async (c) => {
  const parsed = AddToCartInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      {
        code: 'INVALID_INPUT',
        message: 'Invalid add-to-cart payload.',
        issues: parsed.error.issues,
      },
      400,
    );

  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await addToCart(repo, user, parsed.data, resolveNow(c)));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

// Only the type is checked here; the 1-20 range and the cart-wide cap are enforced by the
// service (domain guardrails), so violations get QUANTITY_INVALID / CART_LIMIT_EXCEEDED
// and an audit row, exactly as add_to_cart does.
const PatchItemSchema = z.object({ quantity: z.number() });

cartRouter.patch('/items/:id', async (c) => {
  const user = c.get('authedUser');
  const parsed = PatchItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      { code: 'INVALID_INPUT', message: 'Invalid payload; quantity must be a number.' },
      400,
    );

  const repo = createRepository();
  try {
    return c.json(await updateCartItem(repo, user, c.req.param('id'), parsed.data.quantity));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

cartRouter.delete('/items/:id', async (c) => {
  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await removeCartItem(repo, user, c.req.param('id')));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});
