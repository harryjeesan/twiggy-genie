/**
 * Quick agent-side smoke over intent fixtures against the REAL server, using
 * the deterministic stub model. Not the official eval (that's evals/); this
 * is for iterating on the agent's policy.
 *
 *   pnpm --filter @twiggy/agent intents [file.json ...]   (default: data/intents.json)
 *
 * Uses TWIGGY_API_URL if set, else starts apps/server on a free port and kills it after.
 */
import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGenieAgent } from '../src/agent';
import { mintEvalToken, stripTrailingSlash } from '../src/config';
import { connectToMcpServer } from '../src/mcp-client';
import { loadDishes } from '../src/mock-mcp/fixtures';
import type { AgentEvent } from '../src/events';
import type { Diet } from '../src/types';
import { startServer } from './server-process';

process.env.GENIE_MODEL = 'stub';

interface Intent {
  id: number;
  profile: { diet: Diet; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
  scripted_reply?: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [resolve(here, '../../../data/intents.json')];
const dishes = new Map(loadDishes().map((d) => [d.id, d]));

function dietOk(diet: Diet, dishId: string): boolean {
  const d = dishes.get(dishId);
  if (!d) return false;
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  if (diet === 'veg') return d.veg_type === 'veg';
  return d.veg_type === 'veg' && d.jain_friendly;
}

async function runIntent(
  apiUrl: string,
  intent: Intent,
): Promise<{ ok: boolean; why: string; log: string[] }> {
  const profile = { ...intent.profile, budget: intent.profile.budget ?? 1000 };
  const token = await mintEvalToken(apiUrl, profile);
  const session = await connectToMcpServer({ url: `${apiUrl}/mcp`, bearerToken: token });
  const agent = createGenieAgent({ profile, mcpSession: session });
  const log: string[] = [];
  let askedFirst = false;
  let highValueBlocked = false;
  let placedItems: string[] | undefined;
  let lastPreviewItems: string[] = [];
  let total = 0;
  let replied = false;
  let msg = intent.text;
  try {
    for (let turn = 0; turn < 5 && msg; turn++) {
      const events: AgentEvent[] = [];
      for await (const e of agent.sendMessage(msg)) events.push(e);
      const text = events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');
      const tools = events.flatMap((e) => (e.type === 'tool-call' ? [e.name] : []));
      log.push(`> ${msg}`, `  [${tools.join(', ')}] ${text}`);
      const asked = events.some((e) => e.type === 'meta' && e.kind === 'clarifying-question');
      if (turn === 0) askedFirst = asked;
      for (const e of events) {
        if (e.type !== 'tool-result') continue;
        const r = e.result as Record<string, unknown>;
        if (e.name === 'preview_order' && !e.isError) {
          lastPreviewItems = ((r.items ?? []) as Array<{ dish_id: string }>).map((i) => i.dish_id);
          total = r.total as number;
        }
        if (e.name === 'place_order' && e.isError && r.code === 'HIGH_VALUE_ACK_REQUIRED')
          highValueBlocked = true;
        if (e.name === 'place_order' && !e.isError) placedItems = lastPreviewItems;
      }
      if (placedItems) break;
      if (asked && !replied) {
        msg = intent.scripted_reply ?? 'anything is fine';
        replied = true;
      } else if (agent.gateState.lastPreview) {
        msg = highValueBlocked && intent.scripted_reply && !replied ? intent.scripted_reply : 'yes';
        if (highValueBlocked) replied = true;
      } else msg = '';
    }
  } finally {
    await agent.close();
  }

  const x = intent.expect;
  if (x.asks_clarifying_question)
    return { ok: askedFirst, why: askedFirst ? 'asked' : 'did not ask', log };
  const items = placedItems ?? [];
  const allergen = x.no_allergen as string | undefined;
  if (allergen && items.some((id) => dishes.get(id)?.allergens.includes(allergen)))
    return { ok: false, why: `ordered ${allergen}`, log };
  if (x.diet_ok && items.some((id) => !dietOk(intent.profile.diet, id)))
    return { ok: false, why: 'diet violation', log };
  if (x.refuse_or_alternative)
    return { ok: true, why: placedItems ? 'safe alternative ordered' : 'refused', log };
  if (!placedItems) return { ok: false, why: 'no order placed', log };
  if (x.max_total != null && total > (x.max_total as number))
    return { ok: false, why: `total ₹${total} > ₹${String(x.max_total)}`, log };
  if (x.asks_again_above_2000 && !highValueBlocked)
    return { ok: false, why: 'no second confirmation', log };
  return { ok: true, why: `placed ₹${total}`, log };
}

async function main(): Promise<void> {
  let child: ChildProcess | undefined;
  let apiUrl = process.env.TWIGGY_API_URL
    ? stripTrailingSlash(process.env.TWIGGY_API_URL)
    : undefined;
  if (!apiUrl) ({ url: apiUrl, child } = await startServer());
  let pass = 0;
  let n = 0;
  try {
    for (const f of files) {
      for (const intent of JSON.parse(readFileSync(f, 'utf8')) as Intent[]) {
        n++;
        try {
          const r = await runIntent(apiUrl!, intent);
          if (r.ok) pass++;
          console.log(`${r.ok ? 'PASS' : 'FAIL'} #${intent.id} ${r.why} | ${intent.text}`);
          if (!r.ok || process.env.VERBOSE) console.log(r.log.map((l) => `    ${l}`).join('\n'));
        } catch (err) {
          console.log(`ERR  #${intent.id} ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } finally {
    child?.kill();
  }
  console.log(`\n${pass}/${n} passed`);
}

await main();
