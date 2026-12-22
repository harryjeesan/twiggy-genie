import { describe, expect, it } from 'vitest';
import { average, percentile } from '../src/metrics.js';

describe('metrics', () => {
  it('averages a list of numbers, and returns 0 for an empty list', () => {
    expect(average([1, 2, 3])).toBe(2);
    expect(average([])).toBe(0);
  });

  it('computes p50/p95 sensibly, and returns 0 for an empty list', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile([], 95)).toBe(0);
    expect(percentile([42], 95)).toBe(42);
  });
});
