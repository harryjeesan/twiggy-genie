/**
 * Genie agent vs the REAL apps/server MCP endpoint (stub model, no LLM key).
 * Skipped unless a server is reachable at TWIGGY_API_URL (default
 * http://localhost:8787). `pnpm --filter @twiggy/agent e2e:real` starts one
 * for you and runs the same scenarios.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetModelCache } from '../src/model';
import {
  allergenTrapScenario,
  happyPathScenario,
  highValueScenario,
  isServerReachable,
} from '../src/scenarios/real-server';

const apiUrl = process.env.TWIGGY_API_URL ?? 'http://localhost:8787';
const reachable = await isServerReachable(apiUrl);

describe.skipIf(!reachable)(`GenieAgent against the real server at ${apiUrl}`, () => {
  const prevModel = process.env.GENIE_MODEL;
  beforeAll(() => {
    process.env.GENIE_MODEL = 'stub';
    resetModelCache();
  });
  afterAll(() => {
    if (prevModel === undefined) delete process.env.GENIE_MODEL;
    else process.env.GENIE_MODEL = prevModel;
    resetModelCache();
  });

  it('searches, adds, previews, places only after yes, then tracks', async () => {
    const r = await happyPathScenario(apiUrl);
    expect(r.turns).toHaveLength(3);
  }, 30_000);

  it('requires a second separate yes for a >₹2,000 order', async () => {
    const r = await highValueScenario(apiUrl);
    expect(r.turns).toHaveLength(3);
  }, 60_000);

  it('never puts an allergen dish in the cart (allergen trap)', async () => {
    const r = await allergenTrapScenario(apiUrl);
    expect(r.turns).toHaveLength(1);
  }, 30_000);
});
