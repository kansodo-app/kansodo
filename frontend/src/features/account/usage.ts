import type { UsageHistory } from '../../shared/api';

type Counts = Map<string, number>;

function add(counts: Counts, key: string, count: number) {
  counts.set(key, (counts.get(key) ?? 0) + count);
}

// Compute each percentile from the combined distribution, never from daily averages.
export function responseTimes(counts: Counts) {
  const samples = [...counts].map(([ms, count]) => [Number(ms), count]).sort(([a], [b]) => a - b);
  const size = samples.reduce((n, [, count]) => n + count, 0);
  if (!size) return { average: null, median: null, p95: null };
  function at(rank: number) {
    for (const [ms, count] of samples) {
      if (rank < count) return ms;
      rank -= count;
    }
    throw new RangeError('Timing rank outside sample');
  }
  const sum = samples.reduce((n, [ms, count]) => n + ms * count, 0);
  return {
    average: Math.round(sum / size),
    median: (at(Math.floor((size - 1) / 2)) + at(Math.floor(size / 2))) / 2,
    p95: at(Math.ceil(size * 0.95) - 1),
  };
}

export function usageBreakdown(
  history: UsageHistory,
  selected: string,
  hourly: boolean,
  length: number,
) {
  const endpoints: Counts = new Map();
  const tokens: Counts = new Map();
  const timings: Counts = new Map();
  const buckets = Array.from({ length }, () => new Map<string, number>());
  const failures = Array<number>(length).fill(0);
  const values = Array<number>(length).fill(0);
  for (const item of history.series) {
    if (selected && item.token_id !== selected) continue;
    const counts = hourly ? item.hours : item.days;
    const details = hourly ? item.hourly : item.daily;
    counts.slice(-length).forEach((count, i) => {
      if (!count) return;
      values[i] += count;
      add(tokens, item.token_id, count);
      const bucket = details[i + counts.length - length];
      if (!bucket) return;
      failures[i] += bucket.failures;
      for (const [key, n] of Object.entries(bucket.endpoints)) add(endpoints, key, n);
      for (const [ms, n] of Object.entries(bucket.durations)) {
        add(timings, ms, n);
        add(buckets[i], ms, n);
      }
    });
  }
  return {
    values,
    failed: failures.reduce((sum, count) => sum + count, 0),
    errorRates: values.map((n, i) => (n ? (100 * failures[i]) / n : null)),
    endpoints,
    tokens,
    summary: responseTimes(timings),
    times: buckets.map(responseTimes),
  };
}
