/**
 * Applies pending Drizzle migrations (generated into ../migrations by `pnpm db:generate`)
 * against DATABASE_URL. Run via `pnpm --filter @twiggy/db db:migrate`. The same
 * migrations are applied to PGlite in drizzleRepository.contract.test.ts.
 */
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb } from './client.js';
import { MIGRATIONS_DIR } from './paths.js';

async function main() {
  // getDb() is typed as the driver-agnostic Db; the node-postgres migrator wants its own type.
  await migrate(getDb() as unknown as Parameters<typeof migrate>[0], {
    migrationsFolder: MIGRATIONS_DIR,
  });

  console.log('Migrations applied.');
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
