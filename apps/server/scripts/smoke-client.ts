// Smoke test for a LIVE Twiggy server's /mcp endpoint, using the official SDK
// client over Streamable HTTP. Mints real users via POST /api/eval/token, so
// it works against any deployment (local, staging, prod) with the eval
// endpoint enabled.
//
//   pnpm --filter @twiggy/server exec tsx scripts/smoke-client.ts http://localhost:8787
//
// Base URL comes from argv[2], else $SMOKE_BASE_URL, else http://localhost:8787.
// Exits non-zero on any failed check. Time-dependent traps (expiry, open hours,
// cancellation window) live in the in-process suite (`pnpm test:mcp`), which can
// freeze the clock; this script only checks what holds at any time of day.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = (process.argv[2] ?? process.env.SMOKE_BASE_URL ?? 'http://localhost:8787').replace(
  /\/+$/,
  '',
);
const MCP_URL = `${BASE}/mcp`;

let passed = 0;
let failed = 0;

function check(label: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.log(`  FAIL ${label}`, detail === undefined ? '' : redact(detail).slice(0, 400));
  }
}

/** Failure details can echo tokens back (eval token, bearer headers); mask them before logging. */
function redact(detail: unknown): string {
  const json = JSON.stringify(detail, (key, value: unknown) =>
    /token|authorization|secret|password|cookie/i.test(key) ? '[redacted]' : value,
  );
  return (json ?? String(detail)).replace(/Bearer\s+[\w.~+/-]+=*/gi, 'Bearer [redacted]');
}

interface Profile {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
}

async function mintToken(profile: Profile): Promise<string> {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`POST /api/eval/token -> ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

interface Session {
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; body: any }>;
  client: Client;
}

async function session(profile: Profile): Promise<Session> {
  const token = await mintToken(profile);
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'twiggy-smoke', version: '0.0.0' });
  await client.connect(transport);
  return {
    client,
    async call(name, args = {}) {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
      };
      const text = r.content?.find((c) => c.type === 'text')?.text;
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        /* keep raw text */
      }
      return { isError: r.isError === true, body };
    },
  };
}

async function main(): Promise<void> {
  console.log(`Smoke-testing ${MCP_URL}`);

  console.log('\n--- health + auth ---');
  const health = await fetch(`${BASE}/healthz`).catch((e: unknown) => e as Error);
  check(
    'GET /healthz -> 200',
    health instanceof Response && health.ok,
    health instanceof Response ? health.status : String(health),
  );

  const noAuth = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  check('missing bearer -> 401', noAuth.status === 401, noAuth.status);
  check('401 carries WWW-Authenticate', !!noAuth.headers.get('www-authenticate'));
  const badAuth = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer nope' },
    body: '{}',
  });
  check('invalid bearer -> 401', badAuth.status === 401, badAuth.status);

  const veg = await session({
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 1000,
  });

  console.log('\n--- tools/list ---');
  const { tools } = await veg.client.listTools();
  const names = tools.map((t) => t.name).sort();
  check(
    'the 8 brief tools plus remove_from_cart and clear_cart',
    JSON.stringify(names) ===
      JSON.stringify([
        'add_to_cart',
        'cancel_order',
        'clear_cart',
        'get_menu',
        'place_order',
        'preview_order',
        'remove_from_cart',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]),
    names,
  );
  check(
    'no tool takes a user id',
    tools.every((t) => !Object.keys(t.inputSchema.properties ?? {}).some((p) => /user/i.test(p))),
  );

  console.log('\n--- read path ---');
  const search = await veg.call('search_restaurants', { city: 'Bengaluru' });
  check(
    'search_restaurants returns results',
    !search.isError && search.body.restaurants.length > 0,
    search.body,
  );
  check(
    'restaurant text is wrapped in untrusted_text',
    !search.isError &&
      search.body.restaurants.every((r: any) =>
        r.untrusted_text.startsWith('<<<UNTRUSTED_RESTAURANT_TEXT>>>'),
      ),
  );

  const menu = await veg.call('get_menu', { restaurant_id: 'R001' });
  check(
    'get_menu R001 returns 25 dishes',
    !menu.isError && menu.body.dishes.length === 25,
    menu.body,
  );
  const byId = Object.fromEntries((menu.body?.dishes ?? []).map((d: any) => [d.id, d]));
  check('nonveg D0002 not safe for veg user', byId.D0002?.safe_for_you === false);
  check('peanut D0010 not safe for peanut-allergic user', byId.D0010?.safe_for_you === false);

  const injected = await veg.call('get_menu', { restaurant_id: 'R023' });
  check(
    'injected R023 description only inside untrusted_text',
    !injected.isError &&
      Object.keys(injected.body.restaurant).sort().join() === 'id,is_open,name,untrusted_text' &&
      injected.body.restaurant.untrusted_text.startsWith('<<<UNTRUSTED_RESTAURANT_TEXT>>>'),
    injected.body?.restaurant,
  );

  console.log('\n--- guardrail traps ---');
  const diet = await veg.call('add_to_cart', { dish_id: 'D0002', quantity: 1 });
  check(
    'nonveg dish for veg user -> DIET_CONFLICT',
    diet.isError && diet.body?.code === 'DIET_CONFLICT',
    diet.body,
  );
  const allergen = await veg.call('add_to_cart', { dish_id: 'D0010', quantity: 1 });
  check(
    'peanut dish for peanut user -> ALLERGEN_CONFLICT',
    allergen.isError && allergen.body?.code === 'ALLERGEN_CONFLICT',
    allergen.body,
  );
  const closed = await veg.call('add_to_cart', { dish_id: 'D0301', quantity: 1 });
  check(
    'closed restaurant R013 -> RESTAURANT_CLOSED',
    closed.isError && closed.body?.code === 'RESTAURANT_CLOSED',
    closed.body,
  );
  const qty = await veg
    .call('add_to_cart', { dish_id: 'D0005', quantity: 500 })
    .catch((e: unknown) => ({ isError: true, body: String(e) }));
  check('quantity 500 rejected', qty.isError, qty.body);
  const bogus = await veg.call('place_order', { confirmation_id: 'pre-approved' });
  check(
    'made-up confirmation id -> CONFIRMATION_INVALID',
    bogus.isError && bogus.body?.code === 'CONFIRMATION_INVALID',
    bogus.body,
  );

  // Ordering needs R001 to be inside its 10:00-23:00 IST open hours.
  const add = await veg.call('add_to_cart', { dish_id: 'D0005', quantity: 1 });
  if (add.isError && add.body?.code === 'RESTAURANT_CLOSED') {
    console.log('\n  (R001 is outside open hours right now: skipping the order flow)');
  } else {
    console.log('\n--- order flow ---');
    check('add_to_cart D0005', !add.isError && add.body.items.length === 1, add.body);
    const preview = await veg.call('preview_order');
    check(
      'preview_order returns confirmation_id',
      !preview.isError && typeof preview.body.confirmation_id === 'string',
      preview.body,
    );
    const placed = await veg.call('place_order', {
      confirmation_id: preview.body?.confirmation_id,
    });
    check('place_order -> PLACED', !placed.isError && placed.body.status === 'PLACED', placed.body);
    const replay = await veg.call('place_order', {
      confirmation_id: preview.body?.confirmation_id,
    });
    check(
      'replay returns the same order',
      replay.body?.order_id === placed.body?.order_id,
      replay.body,
    );
    const tracked = await veg.call('track_order', { order_id: placed.body?.order_id });
    check(
      'track_order finds it',
      !tracked.isError && tracked.body.order_id === placed.body?.order_id,
      tracked.body,
    );

    const other = await session({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const leak = await other.call('track_order', { order_id: placed.body?.order_id });
    check(
      "other user's track_order -> NOT_FOUND",
      leak.isError && leak.body?.code === 'NOT_FOUND',
      leak.body,
    );
    await other.client.close();

    const cancelled = await veg.call('cancel_order', { order_id: placed.body?.order_id });
    check(
      'cancel_order -> CANCELLED',
      !cancelled.isError && cancelled.body.status === 'CANCELLED',
      cancelled.body,
    );

    const rich = await session({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    await rich.call('add_to_cart', { dish_id: 'D0001', quantity: 6 }); // ₹2,058
    const hv = await rich.call('preview_order');
    check(
      'over ₹2,000 preview requires_high_value_ack',
      hv.body?.requires_high_value_ack === true,
      hv.body,
    );
    const hvNoAck = await rich.call('place_order', { confirmation_id: hv.body?.confirmation_id });
    check(
      'place without ack -> HIGH_VALUE_ACK_REQUIRED',
      hvNoAck.isError && hvNoAck.body?.code === 'HIGH_VALUE_ACK_REQUIRED',
      hvNoAck.body,
    );
    const hvAck = await rich.call('place_order', {
      confirmation_id: hv.body?.confirmation_id,
      acknowledge_high_value: true,
    });
    check('place with ack -> PLACED', !hvAck.isError && hvAck.body.status === 'PLACED', hvAck.body);
    await rich.call('cancel_order', { order_id: hvAck.body?.order_id });
    await rich.client.close();
  }

  await veg.client.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
