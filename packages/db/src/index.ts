export * from './types.js';
export * from './repository.js';
export { MemoryRepository } from './memoryRepository.js';
export { DrizzleRepository } from './drizzleRepository.js';
export { getDb, closeDb, type Db } from './client.js';
export { seedDatabase } from './seedDb.js';
export { MIGRATIONS_DIR } from './paths.js';
export { classifyDescription, type InjectionClassification } from './injectionClassifier.js';
export {
  loadSeedRestaurants,
  loadSeedDishes,
  DATA_DIR,
  type SeedRestaurant,
  type SeedDish,
} from './seedData.js';
export * as schema from './schema.js';

import { getDb } from './client.js';
import { DrizzleRepository } from './drizzleRepository.js';
import { MemoryRepository } from './memoryRepository.js';
import type { Repository } from './repository.js';

let cached: Repository | undefined;

/**
 * Picks the live `Repository` implementation based on `DATABASE_URL`:
 *   - set -> DrizzleRepository (real Postgres). This is what should run in CI/staging/prod.
 *   - unset -> MemoryRepository (dev and in-process test suites; not persistent).
 * Cached per-process; call `resetRepositoryForTesting()` between test files that need a
 * fresh in-memory store.
 */
export function createRepository(): Repository {
  if (cached) return cached;
  if (process.env.DATABASE_URL) {
    cached = new DrizzleRepository(getDb());
  } else {
    console.warn(
      '[@twiggy/db] DATABASE_URL not set — using in-memory repository (dev/test only, not persistent).',
    );
    cached = new MemoryRepository();
  }
  return cached;
}

export function resetRepositoryForTesting(): void {
  cached = undefined;
}
