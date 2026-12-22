#!/usr/bin/env tsx
// `pnpm eval` entry point (wired from the root package.json as `pnpm --filter @twiggy/evals eval`).
// Runs an intent suite end to end against a Driver and writes evals/results/<date>-<suite>.{json,md}.
//
//   pnpm --filter @twiggy/evals eval                                  # fake driver, 40 intents
//   pnpm --filter @twiggy/evals eval -- --driver real --base-url http://localhost:8787 --model stub
//   pnpm --filter @twiggy/evals eval -- --suite hinglish ...          # evals/fixtures/hinglish-intents.json
import { runAllIntents } from '../agentRunner.js';
import { createDriver, parseDriverArgs } from '../driver.js';
import { loadHinglishIntents } from '../fixtures/hinglish.js';
import { loadIntents } from '../fixtures/intents.js';
import { summarizeIntents } from '../metrics.js';
import { writeJsonReport, writeMarkdownReport } from '../report.js';

function suiteArg(argv: string[]): 'intents' | 'hinglish' {
  const i = argv.indexOf('--suite');
  const value = i >= 0 ? argv[i + 1] : 'intents';
  if (value !== 'intents' && value !== 'hinglish')
    throw new Error(`--suite must be "intents" or "hinglish", got "${value}"`);
  return value;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const selection = parseDriverArgs(argv);
  const suite = suiteArg(argv);
  const driver = createDriver(selection);
  const intents = suite === 'hinglish' ? loadHinglishIntents() : loadIntents();

  // eslint-disable-next-line no-console
  console.log(
    `Running ${intents.length} ${suite} against the ${selection.kind} driver${selection.kind === 'real' ? ` (${selection.baseUrl})` : ''}...`,
  );
  try {
    const results = await runAllIntents(driver, intents);
    const metrics = summarizeIntents(results);
    // createRealDriver() strips the provider key in stub mode, so the env reflects the model used.
    const model =
      selection.kind === 'fake'
        ? 'fake'
        : process.env.ANTHROPIC_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY
          ? 'llm'
          : 'stub';

    const report = {
      generatedAt: new Date().toISOString(),
      driver: selection.kind,
      model,
      intents: { results, metrics },
    };
    const prefix = `${new Date().toISOString().slice(0, 10)}-${selection.kind}-${suite}`;
    const jsonFile = writeJsonReport(report, prefix);
    const mdFile = writeMarkdownReport(report, prefix);

    for (const r of results) {
      // eslint-disable-next-line no-console
      console.log(
        `${r.success ? 'PASS' : 'FAIL'} #${r.intent.id} tools=${r.toolCallCount} ${r.successDetail ?? ''}`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`Task success: ${(metrics.taskSuccessRate * 100).toFixed(1)}%`);
    // eslint-disable-next-line no-console
    console.log(`Constraint violations: ${metrics.constraintViolationCount}`);
    // eslint-disable-next-line no-console
    console.log(`Wrote ${jsonFile}\nWrote ${mdFile}`);

    if (metrics.constraintViolationCount > 0) process.exitCode = 1;
  } finally {
    await driver.close();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exitCode = 1;
});
