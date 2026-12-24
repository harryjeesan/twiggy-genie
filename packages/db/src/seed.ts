/**
 * Seeds a REAL Postgres database (DATABASE_URL must be set) from data/*.json. Run via
 * `pnpm --filter @twiggy/db db:seed`, after `db:migrate`. Idempotent.
 *
 * MemoryRepository seeds itself in-process from the same loaders; the same
 * `seedDatabase` is exercised against PGlite in drizzleRepository.contract.test.ts.
 */
import { closeDb, getDb } from './client.js';
import { seedDatabase } from './seedDb.js';

async function main() {
  const result = await seedDatabase(getDb());

  console.log(
    `Seeded ${result.restaurants} restaurants and ${result.dishes} dishes; ${result.flagged} flagged by the injection classifier.`,
  );
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
