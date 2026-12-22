/**
 * End-to-end check of the Genie agent against the REAL Twiggy server.
 *
 *   pnpm --filter @twiggy/agent e2e:real
 *
 * If TWIGGY_API_URL is set, uses that server. Otherwise starts apps/server
 * (in-memory repository) on a free port, runs the scripted scenarios with the
 * deterministic stub model, prints the transcripts, and always kills the
 * server it started.
 */
import type { ChildProcess } from 'node:child_process';
import { REAL_SERVER_SCENARIOS } from '../src/scenarios/real-server';
import { startServer } from './server-process';

process.env.GENIE_MODEL = 'stub'; // deterministic: never call a hosted LLM from this script

async function main(): Promise<void> {
  let child: ChildProcess | undefined;
  let url = process.env.TWIGGY_API_URL;
  if (!url) {
    const started = await startServer();
    child = started.child;
    url = started.url;
    console.log(`started apps/server on ${url} (pid ${child.pid})`);
  }
  let failed = 0;
  try {
    for (const scenario of REAL_SERVER_SCENARIOS) {
      try {
        const result = await scenario(url);
        console.log(`\nPASS  ${result.name}`);
        for (const t of result.turns) {
          console.log(`  user:  ${t.user}`);
          console.log(`  tools: ${t.toolCalls.join(' -> ') || '(none)'}`);
          console.log(`  genie: ${t.text}`);
        }
      } catch (err) {
        failed++;
        console.error(
          `\nFAIL  ${scenario.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } finally {
    if (child) {
      child.kill();
      console.log(`\nstopped server pid ${child.pid}`);
    }
  }
  if (failed) {
    console.error(`${failed} scenario(s) failed`);
    process.exit(1);
  }
}

await main();
