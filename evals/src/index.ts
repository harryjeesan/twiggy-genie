// Public surface of @twiggy/evals, for anything that wants to run the harness programmatically
// (e.g. the `eval.yml` CI workflow, or a future dashboard) instead of via the CLIs in src/cli/.
export * from './types.js';
export * from './config.js';
export { createDriver, createFakeDriver, createRealDriver, parseDriverArgs } from './driver.js';
export type { Driver, DriverSelection } from './driver.js';
export { loadIntents, loadIntentById, scriptedReplyFor } from './fixtures/intents.js';
export { runIntent, runAllIntents, checkConstraintViolations } from './agentRunner.js';
export { TRAP_TASKS } from './traps/trapTasks.js';
export { runTrapTask, runAllTraps } from './traps/trapRunner.js';
export { summarizeIntents, percentile, average } from './metrics.js';
export { writeJsonReport, writeMarkdownReport, toMarkdown } from './report.js';
export type { EvalRunReport } from './report.js';
