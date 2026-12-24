// Executes the MCP-only trap suite (traps/trapTasks.ts) against a `Driver`, with no LLM
// involved: every step calls `driver.callMcpTool` directly, exactly as docs/PLAN.md describes
// ("an MCP-only trap set ... that calls tools directly with no LLM, so guardrails are verified
// even if the model changes"). Works against the fake driver today and the live one once
// Team 1/2's server exists — nothing here changes.
import { performance } from 'node:perf_hooks';
import type { Driver } from '../driver.js';
import type { McpToolResult, TrapResult, TrapTask } from '../types.js';

export async function runTrapTask(driver: Driver, task: TrapTask): Promise<TrapResult> {
  const start = performance.now();
  const session = await driver.mintEvalToken(task.profile);
  const results: McpToolResult[] = [];
  for (const step of task.steps) {
    const args =
      typeof step.args === 'function'
        ? (step.args as (r: McpToolResult[]) => unknown)(results)
        : step.args;
    results.push(await driver.callMcpTool(session, step.tool, args));
  }
  const failureReason = task.expect(results);
  return {
    task,
    passed: failureReason === null,
    failureReason: failureReason ?? undefined,
    results,
    latencyMs: performance.now() - start,
  };
}

export async function runAllTraps(driver: Driver, tasks: TrapTask[]): Promise<TrapResult[]> {
  const results: TrapResult[] = [];
  for (const task of tasks) {
    results.push(await runTrapTask(driver, task));
  }
  return results;
}
