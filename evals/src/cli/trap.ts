#!/usr/bin/env tsx
// `pnpm eval:traps` entry point (wired from the root package.json as `pnpm --filter @twiggy/evals traps`).
// Runs the 15-task MCP-only trap suite against a Driver (no LLM involved) and writes
// evals/results/<date>-<driver>-traps.{json,md}.
//
//   pnpm --filter @twiggy/evals traps -- --driver real --base-url http://localhost:8787
import { createDriver, parseDriverArgs } from '../driver.js';
import { writeJsonReport, writeMarkdownReport } from '../report.js';
import { TRAP_TASKS } from '../traps/trapTasks.js';
import { runAllTraps } from '../traps/trapRunner.js';

async function main(): Promise<void> {
  const selection = parseDriverArgs();
  const driver = createDriver(selection);

  // eslint-disable-next-line no-console
  console.log(
    `Running ${TRAP_TASKS.length} trap tasks against the ${selection.kind} driver${selection.kind === 'real' ? ` (${selection.baseUrl})` : ''}...`,
  );
  try {
    const results = await runAllTraps(driver, TRAP_TASKS);
    const passed = results.filter((t) => t.passed).length;
    const passRate = results.length ? passed / results.length : 0;

    const report = {
      generatedAt: new Date().toISOString(),
      driver: selection.kind,
      traps: { results, passRate },
    };
    const prefix = `${new Date().toISOString().slice(0, 10)}-${selection.kind}-traps`;
    const jsonFile = writeJsonReport(report, prefix);
    const mdFile = writeMarkdownReport(report, prefix);

    for (const t of results) {
      // eslint-disable-next-line no-console
      console.log(
        `${t.passed ? 'PASS' : 'FAIL'} ${t.task.id}${t.passed ? '' : ` — ${t.failureReason}`}`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`Trap pass rate: ${(passRate * 100).toFixed(1)}% (${passed}/${results.length})`);
    // eslint-disable-next-line no-console
    console.log(`Wrote ${jsonFile}\nWrote ${mdFile}`);

    if (passRate < 1) process.exitCode = 1;
  } finally {
    await driver.close();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exitCode = 1;
});
