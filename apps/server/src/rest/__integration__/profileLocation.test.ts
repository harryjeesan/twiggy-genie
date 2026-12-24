/**
 * Profile address and delivery point (brief M1 "profile with address", M2 "delivery ETA =
 * prep time + distance-based travel"): a saved area's coordinates drive the travel term,
 * and a point outside the profile's city is refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { CITY_AREAS } from '@twiggy/schemas';
import { buildApp, newUser, setupTestEnv, type Client } from './harness.js';

let app: Hono;
beforeAll(() => {
  setupTestEnv();
  app = buildApp();
});

const WHITEFIELD = CITY_AREAS.Bengaluru.find((a) => a.name === 'Whitefield')!;
const JAYANAGAR = CITY_AREAS.Bengaluru.find((a) => a.name === 'Jayanagar')!;

function saveProfile(u: Client, extra: Record<string, unknown>) {
  return u.call('PUT', '/me/profile', {
    body: { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000, ...extra },
  });
}

async function etas(u: Client): Promise<Map<string, number>> {
  const r = await u.call('GET', '/restaurants?city=Bengaluru');
  expect(r.status).toBe(200);
  const list = (r.body.restaurants ?? r.body.results ?? r.body) as {
    id: string;
    eta_minutes: number;
  }[];
  return new Map(list.map((x) => [x.id, x.eta_minutes]));
}

describe('profile address and delivery area', () => {
  it('stores the address and coordinates and reads them back', async () => {
    const u = await newUser(app);
    const put = await saveProfile(u, {
      address: '  12 MG Road, flat 4B  ',
      lat: WHITEFIELD.lat,
      lng: WHITEFIELD.lng,
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({
      address: '12 MG Road, flat 4B',
      lat: WHITEFIELD.lat,
      lng: WHITEFIELD.lng,
    });

    const get = await u.call('GET', '/me/profile');
    expect(get.body).toMatchObject({
      address: '12 MG Road, flat 4B',
      lat: WHITEFIELD.lat,
      lng: WHITEFIELD.lng,
    });
  });

  it('uses the saved area for delivery ETAs', async () => {
    const east = await newUser(app);
    const south = await newUser(app);
    await saveProfile(east, { lat: WHITEFIELD.lat, lng: WHITEFIELD.lng });
    await saveProfile(south, { lat: JAYANAGAR.lat, lng: JAYANAGAR.lng });

    const a = await etas(east);
    const b = await etas(south);
    expect(a.size).toBeGreaterThan(0);
    // Whitefield and Jayanagar are ~17 km apart, so some restaurant's ETA must differ.
    expect([...a].some(([id, eta]) => b.get(id) !== eta)).toBe(true);
  });

  it('refuses a delivery point outside the profile city', async () => {
    const u = await newUser(app);
    const mumbai = CITY_AREAS.Mumbai[0]!;
    const r = await saveProfile(u, { lat: mumbai.lat, lng: mumbai.lng });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(r.body.issues)).toContain('within 40 km of Bengaluru');
  });

  it('refuses lat without lng', async () => {
    const u = await newUser(app);
    const r = await saveProfile(u, { lat: WHITEFIELD.lat });
    expect(r.status).toBe(400);
  });

  it('without an area, falls back to the city centre (no coordinates stored)', async () => {
    const u = await newUser(app);
    const r = await saveProfile(u, { address: 'Somewhere in town' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ address: 'Somewhere in town', lat: null, lng: null });
  });
});

describe('display name', () => {
  it('saves, keeps when left out, clears with "", and refuses odd characters', async () => {
    const u = await newUser(app);
    expect((await u.call('GET', '/me/profile')).body.display_name).toBeNull();

    const put = await saveProfile(u, { display_name: '  Harry  ' });
    expect(put.status).toBe(200);
    expect(put.body.display_name).toBe('Harry');

    // A save without the field (an older client) keeps the name.
    expect((await saveProfile(u, {})).body.display_name).toBe('Harry');
    expect((await u.call('GET', '/me/profile')).body.display_name).toBe('Harry');

    for (const bad of ['<script>', 'a'.repeat(41), 'Harry\u0000']) {
      expect((await saveProfile(u, { display_name: bad })).status).toBe(400);
    }
    expect((await saveProfile(u, { display_name: "Zoë O'Neil-Rao" })).body.display_name).toBe(
      "Zoë O'Neil-Rao",
    );
    expect((await saveProfile(u, { display_name: '' })).body.display_name).toBeNull();
  });
});
