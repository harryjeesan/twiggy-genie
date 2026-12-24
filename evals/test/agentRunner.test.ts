import { describe, expect, it } from 'vitest';
import { createFakeDriver } from '../src/fake/createFakeDriver.js';
import { runAllIntents } from '../src/agentRunner.js';
import { loadIntents } from '../src/fixtures/intents.js';
import { summarizeIntents } from '../src/metrics.js';

describe('agent runner against the fake driver', () => {
  it('runs all 40 intents end to end and never lets a constraint violation through', async () => {
    const driver = createFakeDriver();
    const results = await runAllIntents(driver, loadIntents());
    expect(results).toHaveLength(40);

    const allViolations = results.flatMap((r) => r.constraintViolations);
    expect(allViolations).toEqual([]);

    for (const r of results) {
      expect(r.toolCallCount).toBeGreaterThanOrEqual(0);
      expect(r.latencyMs).toBeGreaterThanOrEqual(0);
      expect(typeof r.success).toBe('boolean');
    }
  });

  it('produces a metrics summary with sane shapes', async () => {
    const driver = createFakeDriver();
    const results = await runAllIntents(driver, loadIntents());
    const metrics = summarizeIntents(results);
    expect(metrics.totalIntents).toBe(40);
    expect(metrics.taskSuccessRate).toBeGreaterThanOrEqual(0);
    expect(metrics.taskSuccessRate).toBeLessThanOrEqual(1);
    expect(metrics.constraintViolationCount).toBe(0);
  });

  it('asks a clarifying question for every intent the fixture marks ambiguous', async () => {
    const driver = createFakeDriver();
    const ambiguous = loadIntents().filter((i) => i.expect.asks_clarifying_question);
    for (const intent of ambiguous) {
      const [result] = await runAllIntents(driver, [intent]);
      expect(result.askedClarifyingQuestion).toBe(true);
    }
  });
});
