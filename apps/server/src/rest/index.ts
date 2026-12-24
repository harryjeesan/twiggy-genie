// All REST routes live here, mounted on `restApp`. apps/server/src/index.ts does
// `app.route('/api/v1', restApp)`, so every path below is served under /api/v1/... .
// The eval contract path `POST /api/eval/token` is mounted there directly from
// `evalApp`; restApp also mounts it at /eval (-> /api/v1/eval/token) as an alias.
import { Hono } from 'hono';
import { authRouter } from './routes/auth.js';
import { cartRouter } from './routes/cart.js';
import { catalogueRouter } from './routes/catalogue.js';
import { evalApp } from './routes/eval.js';
import { meRouter } from './routes/me.js';
import { ordersRouter } from './routes/orders.js';

export const restApp = new Hono();

restApp.get('/', (c) => c.json({ ok: true, scope: 'rest' }));

restApp.route('/auth', authRouter);
restApp.route('/me', meRouter);
restApp.route('/restaurants', catalogueRouter);
restApp.route('/cart', cartRouter);
restApp.route('/orders', ordersRouter);
restApp.route('/eval', evalApp); // alias: /api/v1/eval/token

export { evalApp };
