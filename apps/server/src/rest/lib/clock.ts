/**
 * "Now", with a test-mode override. Per docs/PLAN.md: "A clock override header is
 * allowed only in test mode." Guarded by TEST_MODE (also read by Team 2/5, per
 * turbo.json's `test` task env list: DATABASE_URL, SIM_SPEED, TEST_MODE).
 */
import type { Context } from 'hono';

export const TEST_CLOCK_HEADER = 'x-test-clock';

export function resolveNow(c: Context): Date {
  if (process.env.TEST_MODE === 'true') {
    const override = c.req.header(TEST_CLOCK_HEADER);
    if (override) {
      const parsed = new Date(override);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  return new Date();
}

export function resolveSimSpeed(): number {
  const raw = process.env.SIM_SPEED;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}
