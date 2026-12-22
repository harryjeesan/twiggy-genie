import { describe, expect, it } from 'vitest';
import { createDriver, parseDriverArgs } from '../src/driver.js';
import { loadHinglishIntents } from '../src/fixtures/hinglish.js';
import { loadIntents, scriptedReplyFor } from '../src/fixtures/intents.js';
import { NON_DOMAIN_ERROR_CODE, normalizeCallToolResult } from '../src/real/mcpToolClient.js';
import { TRAP_TASKS } from '../src/traps/trapTasks.js';
import { runAllTraps } from '../src/traps/trapRunner.js';

describe('real driver: MCP result normalisation', () => {
  it("parses a successful tool result's JSON text content", () => {
    const r = normalizeCallToolResult({ content: [{ type: 'text', text: '{"restaurants":[]}' }] });
    expect(r).toMatchObject({ isError: false, data: { restaurants: [] } });
  });

  it('parses a structured {code,message,hint} tool error', () => {
    const r = normalizeCallToolResult({
      isError: true,
      content: [
        {
          type: 'text',
          text: '{"code":"ALLERGEN_CONFLICT","message":"contains peanut","hint":"try another"}',
        },
      ],
    });
    expect(r.error).toEqual({
      code: 'ALLERGEN_CONFLICT',
      message: 'contains peanut',
      hint: 'try another',
    });
  });

  it('maps a non-JSON tool error (SDK schema validation text) to a non-domain code', () => {
    const r = normalizeCallToolResult({
      isError: true,
      content: [{ type: 'text', text: 'MCP error -32602: Input validation error' }],
    });
    expect(r.error?.code).toBe(NON_DOMAIN_ERROR_CODE);
  });
});

describe('driver selection', () => {
  it('defaults to the fake driver', () => {
    expect(parseDriverArgs([]).kind).toBe(
      process.env.TWIGGY_SERVER_URL || process.env.EVAL_DRIVER === 'real' ? 'real' : 'fake',
    );
  });

  it('parses --driver, --base-url and --model in both spaced and = forms', () => {
    expect(
      parseDriverArgs(['--driver', 'real', '--base-url', 'http://x:1', '--model=stub']),
    ).toEqual({
      kind: 'real',
      baseUrl: 'http://x:1',
      model: 'stub',
    });
    expect(() => parseDriverArgs(['--driver', 'nope'])).toThrow();
  });
});

describe('Hinglish fixture', () => {
  it('loads 4-6 cases with ids outside the 40-intent range and registers their scripted replies', () => {
    const hinglish = loadHinglishIntents();
    expect(hinglish.length).toBeGreaterThanOrEqual(4);
    expect(hinglish.length).toBeLessThanOrEqual(6);
    const original = new Set(loadIntents().map((i) => i.id));
    for (const i of hinglish) expect(original.has(i.id)).toBe(false);
    for (const i of hinglish.filter((h) => h.expect.asks_clarifying_question))
      expect(scriptedReplyFor(i.id)).toBeTruthy();
  });
});

// Live check, only when pointed at a running server: EVAL_REAL_BASE_URL=http://localhost:8787 pnpm test
describe.skipIf(!process.env.EVAL_REAL_BASE_URL)('real driver against a live server', () => {
  it('runs the full trap suite', async () => {
    const driver = createDriver({
      kind: 'real',
      baseUrl: process.env.EVAL_REAL_BASE_URL!,
      model: 'stub',
    });
    try {
      const results = await runAllTraps(driver, TRAP_TASKS);
      expect(
        results.filter((r) => !r.passed).map((r) => `${r.task.id}: ${r.failureReason}`),
      ).toEqual([]);
    } finally {
      await driver.close();
    }
  }, 120_000);
});
