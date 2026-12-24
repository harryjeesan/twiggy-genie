/**
 * Starts apps/server (in-memory repository) on a free port for local
 * end-to-end scripts. Callers must `child.kill()` when done.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isServerReachable } from '../src/scenarios/real-server';

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '../../../apps/server');

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => res(port));
    });
  });
}

export async function startServer(): Promise<{ url: string; child: ChildProcess }> {
  const port = await freePort();
  const tsxLoader = import.meta.resolve('tsx/esm');
  const child = spawn(process.execPath, ['--import', tsxLoader, 'src/index.ts'], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(port), NODE_ENV: 'development', DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  const url = `http://localhost:${port}`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`server exited early (${child.exitCode}):\n${log}`);
    if (await isServerReachable(url, 500)) return { url, child };
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill();
  throw new Error(`server did not become healthy in 30s:\n${log}`);
}
