/**
 * Real Postgres connection via node-postgres + Drizzle. Works against the local
 * docker-compose Postgres (dev/CI) and against Neon (Neon speaks standard Postgres
 * wire protocol over `pg`, so no separate serverless driver is required for this
 * server, which runs as a long-lived Fly.io process rather than an edge function).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.js';

/**
 * Any Drizzle Postgres database over this schema: node-postgres in production, PGlite
 * (in-process Postgres) in the repository contract tests. DrizzleRepository only uses
 * the driver-agnostic query builder + transaction API, so both fit.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let pool: pg.Pool | undefined;
let db: Db | undefined;

export function getDb(): Db {
  if (db) return db;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not set. Either set it to a real Postgres connection string, ' +
        'or use createRepository() from packages/db/src/index.ts, which falls back ' +
        'to the in-memory repository when DATABASE_URL is unset.',
    );
  }
  pool = new pg.Pool({ connectionString });
  db = drizzle(pool, { schema });
  return db;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  db = undefined;
}
