import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** packages/db/migrations (fileURLToPath, not URL.pathname, so Windows paths work). */
export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
