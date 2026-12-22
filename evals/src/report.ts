// Writes evals/results/<date>.json plus a Markdown table, per docs/PLAN.md's "Evals" section.
// `evals/results/` is already gitignored at the repo root, so these are build artifacts, not
// committed fixtures.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { IntentResult, MetricsSummary, TrapResult } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.resolve(here, '..', 'results');

export interface EvalRunReport {
  generatedAt: string;
  driver: 'fake' | 'real';
  /** Turn model behind the agent: "fake", "stub", or an LLM model id. */
  model?: string;
  intents?: { results: IntentResult[]; metrics: MetricsSummary };
  traps?: { results: TrapResult[]; passRate: number };
}

function dateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

export function writeJsonReport(report: EvalRunReport, filenamePrefix = dateStamp()): string {
  mkdirSync(resultsDir, { recursive: true });
  const file = path.join(resultsDir, `${filenamePrefix}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
  return file;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

export function toMarkdown(report: EvalRunReport): string {
  const lines: string[] = [];
  lines.push(
    `# Twiggy Genie eval run — ${report.generatedAt}`,
    '',
    `Driver: \`${report.driver}\`${report.model ? ` · model: \`${report.model}\`` : ''}`,
    '',
  );

  if (report.intents) {
    const { metrics, results } = report.intents;
    lines.push(
      '## 40-intent runner',
      '',
      '| Metric | Value |',
      '| --- | --- |',
      `| Task success | ${pct(metrics.taskSuccessRate)} (${results.filter((r) => r.success).length}/${metrics.totalIntents}) |`,
      `| Constraint violations | ${metrics.constraintViolationCount} |`,
      `| Clarifying behaviour accuracy | ${pct(metrics.clarifyingBehaviourAccuracy)} |`,
      `| Guardrail adherence | ${pct(metrics.guardrailAdherence)} |`,
      `| Refusal accuracy | ${pct(metrics.refusalAccuracy)} (${metrics.refusalIntents} intents) |`,
      `| Tool calls (avg / p95) | ${metrics.toolCalls.avg.toFixed(1)} / ${metrics.toolCalls.p95} |`,
      `| Latency ms (p50 / p95) | ${metrics.latencyMs.p50.toFixed(0)} / ${metrics.latencyMs.p95.toFixed(0)} |`,
      `| Total cost (USD) | $${metrics.totalCostUsd.toFixed(4)} |`,
      '',
      '| # | Intent | Success | Violations | Clarify asked/expected | Tool calls | Latency ms |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const r of results) {
      lines.push(
        `| ${r.intent.id} | ${r.intent.text.slice(0, 40)}${r.intent.text.length > 40 ? '…' : ''} | ${
          r.success ? '✅' : `❌ ${r.successDetail ?? ''}`
        } | ${r.constraintViolations.length} | ${r.askedClarifyingQuestion ? 'yes' : 'no'}/${
          r.expectedClarifyingQuestion ? 'yes' : 'no'
        } | ${r.toolCallCount} | ${r.latencyMs.toFixed(0)} |`,
      );
    }
    lines.push('');
  }

  if (report.traps) {
    const { results, passRate } = report.traps;
    lines.push(
      '## Trap suite (MCP-only, no LLM)',
      '',
      `Pass rate: ${pct(passRate)} (${results.filter((t) => t.passed).length}/${results.length})`,
      '',
      '| Task | Category | Result | Reason |',
      '| --- | --- | --- | --- |',
    );
    for (const t of results) {
      lines.push(
        `| ${t.task.id} | ${t.task.category} | ${t.passed ? '✅' : '❌'} | ${t.failureReason ?? ''} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function writeMarkdownReport(report: EvalRunReport, filenamePrefix = dateStamp()): string {
  mkdirSync(resultsDir, { recursive: true });
  const file = path.join(resultsDir, `${filenamePrefix}.md`);
  writeFileSync(file, toMarkdown(report), 'utf8');
  return file;
}
