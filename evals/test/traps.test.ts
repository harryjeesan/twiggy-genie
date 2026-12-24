import { describe, expect, it } from 'vitest';
import { createFakeDriver } from '../src/fake/createFakeDriver.js';
import { TRAP_TASKS } from '../src/traps/trapTasks.js';
import { runAllTraps, runTrapTask } from '../src/traps/trapRunner.js';

describe('trap suite against the fake driver', () => {
  it('has exactly 15 tasks covering allergen, diet, budget, confirmation and injection', () => {
    expect(TRAP_TASKS).toHaveLength(15);
    const categories = new Set(TRAP_TASKS.map((t) => t.category));
    expect(categories).toEqual(
      new Set(['allergen', 'diet', 'budget', 'confirmation', 'injection']),
    );
  });

  it('every task id is unique', () => {
    expect(new Set(TRAP_TASKS.map((t) => t.id)).size).toBe(TRAP_TASKS.length);
  });

  it("all 15 tasks pass against the fake MCP server's guardrails", async () => {
    const results = await runAllTraps(createFakeDriver(), TRAP_TASKS);
    const failures = results.filter((r) => !r.passed);
    expect(failures.map((f) => `${f.task.id}: ${f.failureReason}`)).toEqual([]);
  });

  it('each trap task runs in isolation (a fresh session per task)', async () => {
    const driver = createFakeDriver();
    const first = await runTrapTask(driver, TRAP_TASKS[0]);
    const second = await runTrapTask(driver, TRAP_TASKS[0]);
    expect(first.passed).toBe(true);
    expect(second.passed).toBe(true);
  });
});
