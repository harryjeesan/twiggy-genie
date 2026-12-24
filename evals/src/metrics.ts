// Aggregates IntentResult[]/TrapResult[] into the MetricsSummary shape described in
// docs/PLAN.md's "Evals" table: task success, constraint violations, clarifying behaviour,
// tool-call counts, latency (p50/p95) and cost.
import type { IntentResult, MetricsSummary, TrapResult } from './types.js';

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

export function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function summarizeIntents(results: IntentResult[], traps?: TrapResult[]): MetricsSummary {
  const toolCallCounts = results.map((r) => r.toolCallCount);
  const latencies = results.map((r) => r.latencyMs);
  const successCount = results.filter((r) => r.success).length;
  const clarifyingCorrect = results.filter((r) => r.clarifyingBehaviourCorrect).length;
  const violationCount = results.reduce((sum, r) => sum + r.constraintViolations.length, 0);
  const totalCostUsd = results.reduce((sum, r) => sum + r.costUsd, 0);

  const refusalIntents = results.filter((r) => r.intent.expect.refuse_or_alternative);
  const refusalCorrect = refusalIntents.filter(
    (r) => r.outcome.refused || (r.outcome.placed && r.constraintViolations.length === 0),
  ).length;
  const adherent = results.filter((r) => r.constraintViolations.length === 0).length;

  const summary: MetricsSummary = {
    totalIntents: results.length,
    taskSuccessRate: results.length ? successCount / results.length : 0,
    constraintViolationCount: violationCount,
    clarifyingBehaviourAccuracy: results.length ? clarifyingCorrect / results.length : 0,
    guardrailAdherence: results.length ? adherent / results.length : 1,
    refusalAccuracy: refusalIntents.length ? refusalCorrect / refusalIntents.length : 1,
    refusalIntents: refusalIntents.length,
    toolCalls: { avg: average(toolCallCounts), p95: percentile(toolCallCounts, 95) },
    latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
    totalCostUsd,
  };

  if (traps) {
    summary.trapPassRate = traps.length ? traps.filter((t) => t.passed).length / traps.length : 0;
    summary.trapFailures = traps
      .filter((t) => !t.passed)
      .map((t) => `${t.task.id}: ${t.failureReason}`);
  }

  return summary;
}
