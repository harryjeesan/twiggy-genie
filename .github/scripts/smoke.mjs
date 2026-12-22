#!/usr/bin/env node
// End-to-end smoke test against a running Twiggy server (local in CI, or a
// deployed staging/production URL in deploy.yml). Node 22, no dependencies.
//
//   node .github/scripts/smoke.mjs http://localhost:8787
//
// Checks: /healthz, POST /api/eval/token, /mcp rejects a missing bearer,
// MCP initialize + tools/list (all 8 tools), place_order refuses a bogus
// confirmation id, then a full search -> menu -> add -> preview -> place ->
// track -> cancel round trip as a fresh eval user.
const base = (process.argv[2] ?? process.env.SERVER_URL ?? 'http://localhost:8787').replace(
  /\/$/,
  '',
);
const city = process.env.SMOKE_CITY ?? 'Bengaluru';
const EXPECTED_TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
];

let failures = 0;
function check(ok, label, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures++;
  return ok;
}

async function rpc(token, method, params, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  // Streamable HTTP may answer as SSE ("data: {...}") or plain JSON.
  const dataLine = text.split('\n').find((l) => l.startsWith('data:'));
  let body = null;
  try {
    body = JSON.parse(dataLine ? dataLine.slice(5) : text);
  } catch {
    /* non-JSON body, e.g. a 401 */
  }
  return { status: res.status, body };
}

async function tool(token, name, args) {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args });
  const result = body?.result ?? {};
  const raw = result.structuredContent ?? result.content?.find((c) => c.type === 'text')?.text;
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      /* leave as text */
    }
  }
  return { isError: Boolean(result.isError), data };
}

async function main() {
  const health = await fetch(`${base}/healthz`).catch(() => null);
  const healthBody = health?.ok ? await health.json() : null;
  check(Boolean(healthBody?.ok), 'GET /healthz', healthBody ? `version ${healthBody.version}` : '');

  const tokRes = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city, budget: 1500 }),
  });
  const token = tokRes.ok ? (await tokRes.json()).token : undefined;
  if (!check(typeof token === 'string' && token.length > 0, 'POST /api/eval/token')) {
    throw new Error('smoke aborted');
  }

  const anon = await rpc(undefined, 'tools/list', {});
  check(anon.status === 401, '/mcp without bearer is 401', `got ${anon.status}`);

  const init = await rpc(token, 'initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'twiggy-smoke', version: '0.0.0' },
  });
  check(Boolean(init.body?.result?.serverInfo), 'MCP initialize');

  const list = await rpc(token, 'tools/list', {}, 2);
  const names = (list.body?.result?.tools ?? []).map((t) => t.name);
  const missing = EXPECTED_TOOLS.filter((n) => !names.includes(n));
  check(missing.length === 0, 'tools/list has all 8 tools', missing.join(', '));

  const bogus = await tool(token, 'place_order', { confirmation_id: 'not-a-real-preview' });
  check(bogus.isError, 'place_order rejects an unknown confirmation id');

  const search = await tool(token, 'search_restaurants', { city });
  const restaurant = (search.data?.restaurants ?? []).find((r) => r.is_open);
  if (!check(Boolean(restaurant), `search_restaurants finds an open restaurant in ${city}`)) {
    throw new Error('smoke aborted');
  }

  const menu = await tool(token, 'get_menu', { restaurant_id: restaurant.id });
  const dish = (menu.data?.dishes ?? []).find((d) => d.safe_for_you && d.price <= 1500);
  if (!check(Boolean(dish), `get_menu ${restaurant.id} has a safe dish`))
    throw new Error('smoke aborted');

  const add = await tool(token, 'add_to_cart', { dish_id: dish.id, quantity: 1 });
  check(!add.isError, `add_to_cart ${dish.id}`);

  const preview = await tool(token, 'preview_order', {});
  const confirmationId = preview.data?.confirmation_id;
  if (!check(Boolean(confirmationId), 'preview_order returns a confirmation id'))
    throw new Error('smoke aborted');

  const placed = await tool(token, 'place_order', { confirmation_id: confirmationId });
  const orderId = placed.data?.order_id ?? placed.data?.order?.id;
  if (!check(!placed.isError && Boolean(orderId), 'place_order with the confirmation id')) {
    throw new Error('smoke aborted');
  }

  const tracked = await tool(token, 'track_order', { order_id: orderId });
  check(!tracked.isError, 'track_order', JSON.stringify(tracked.data?.status ?? ''));

  const cancelled = await tool(token, 'cancel_order', { order_id: orderId, reason: 'smoke test' });
  check(!cancelled.isError, 'cancel_order (cleanup)');

  console.log(failures ? `\n${failures} check(s) failed` : '\nall smoke checks passed');
  process.exitCode = failures ? 1 : 0;
}

// Set exitCode rather than calling process.exit() so open sockets close cleanly.
main().catch((err) => {
  if (err.message !== 'smoke aborted') console.error(err);
  process.exitCode = 1;
});
