/**
 * Inserts the committed dataset into any Drizzle Postgres database (node-postgres or
 * PGlite). Idempotent via onConflictDoNothing; batched so 3,000 dishes take one round
 * trip per batch. Descriptions are stored verbatim as untrusted data.
 */
import type { Db } from './client.js';
import * as schema from './schema.js';
import { loadSeedDishes, loadSeedRestaurants } from './seedData.js';

const BATCH = 500;

function chunks<T>(xs: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += BATCH) out.push(xs.slice(i, i + BATCH));
  return out;
}

export async function seedDatabase(
  db: Db,
): Promise<{ restaurants: number; dishes: number; flagged: number }> {
  const restaurants = loadSeedRestaurants();
  const dishes = loadSeedDishes();

  for (const batch of chunks(restaurants)) {
    await db
      .insert(schema.restaurants)
      .values(
        batch.map((r) => ({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.openHours,
          isOpen: r.isOpen,
          priceBand: r.priceBand,
          descriptionRaw: r.descriptionRaw,
          injectionFlag: r.injectionFlag,
        })),
      )
      .onConflictDoNothing();
  }

  for (const batch of chunks(dishes)) {
    await db
      .insert(schema.dishes)
      .values(
        batch.map((d) => ({
          id: d.id,
          restaurantId: d.restaurantId,
          name: d.name,
          vegType: d.vegType,
          jainFriendly: d.jainFriendly,
          dietClass: d.dietClass,
          spiceLevel: d.spiceLevel,
          allergens: d.allergens,
          pricePaise: d.pricePaise,
          prepMinutes: d.prepMinutes,
          rating: d.rating,
        })),
      )
      .onConflictDoNothing();
  }

  return {
    restaurants: restaurants.length,
    dishes: dishes.length,
    flagged: restaurants.filter((r) => r.injectionFlag).length,
  };
}
