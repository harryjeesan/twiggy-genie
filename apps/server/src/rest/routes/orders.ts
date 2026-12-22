import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { createRepository } from '@twiggy/db';
import { PlaceOrderInputSchema } from '@twiggy/schemas';
import { requireAuth } from '../lib/auth.js';
import { resolveNow } from '../lib/clock.js';
import { ServiceError, statusForCode } from '../lib/errors.js';
import { cancelOrder, placeOrder, previewOrder, trackOrder } from '../lib/service.js';

export const ordersRouter = new Hono();
ordersRouter.use('*', requireAuth);

function handleServiceError(err: unknown) {
  if (err instanceof ServiceError) {
    return {
      body: { code: err.code, message: err.message, hint: err.hint },
      status: statusForCode(err.code),
    };
  }
  throw err;
}

ordersRouter.post('/preview', async (c) => {
  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await previewOrder(repo, user, resolveNow(c)));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

ordersRouter.post('/', async (c) => {
  const parsed = PlaceOrderInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json(
      {
        code: 'INVALID_INPUT',
        message: 'Invalid place-order payload.',
        issues: parsed.error.issues,
      },
      400,
    );

  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await placeOrder(repo, user, parsed.data, resolveNow(c)), 201);
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

ordersRouter.get('/:id', async (c) => {
  const user = c.get('authedUser');
  const repo = createRepository();
  try {
    return c.json(await trackOrder(repo, user, c.req.param('id'), resolveNow(c)));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

const CancelBodySchema = z.object({ reason: z.string().max(500).optional() });

ordersRouter.post('/:id/cancel', async (c) => {
  const user = c.get('authedUser');
  const parsedBody = CancelBodySchema.safeParse(await c.req.json().catch(() => ({})));
  const reason = parsedBody.success ? parsedBody.data.reason : undefined;

  const repo = createRepository();
  try {
    return c.json(await cancelOrder(repo, user, c.req.param('id'), reason, resolveNow(c)));
  } catch (err) {
    const { body, status } = handleServiceError(err);
    return c.json(body, status);
  }
});

/**
 * SSE order tracking. Polls `trackOrder` (the same pure-function-derived status
 * everything else uses) once a second and pushes an update whenever the status
 * changes, closing the stream once DELIVERED/CANCELLED. `SIM_SPEED` (env, default 1)
 * makes this fast for demos/tests, per docs/PLAN.md's lifecycle simulator section.
 */
ordersRouter.get('/:id/stream', (c) => {
  const user = c.get('authedUser');
  const orderId = c.req.param('id');
  const repo = createRepository();

  return streamSSE(c, async (stream) => {
    let lastStatus: string | undefined;
    for (;;) {
      let payload;
      try {
        payload = await trackOrder(repo, user, orderId, resolveNow(c));
      } catch (err) {
        const { body } = handleServiceError(err);
        await stream.writeSSE({ event: 'error', data: JSON.stringify(body) });
        return;
      }
      if (payload.status !== lastStatus) {
        await stream.writeSSE({ event: 'status', data: JSON.stringify(payload) });
        lastStatus = payload.status;
      }
      if (payload.status === 'DELIVERED' || payload.status === 'CANCELLED') return;
      await stream.sleep(1000);
    }
  });
});
