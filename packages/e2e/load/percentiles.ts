export interface Percentiles {
  count: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

/** nearest-rank の百分位。標本が無ければ null (0 と書くと「0 ms だった」と読めてしまう) */
export function summarize(samples: readonly number[]): Percentiles {
  const sorted = Float64Array.from(samples).sort();
  const at = (ratio: number) => (sorted.length === 0 ? null : sorted[Math.ceil(ratio * sorted.length) - 1]!);
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
