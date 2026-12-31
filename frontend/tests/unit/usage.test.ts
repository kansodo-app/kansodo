// @vitest-environment node
import { expect, it } from 'vitest';
import { responseTimes, usageBreakdown } from '../../src/features/account/usage';
import type { UsageHistory } from '../../src/shared/api';
import { formatChartPercent } from '../../src/shared/ui/TrendChart';

it('distinguishes rare failures and small ranking shares from exact zero or full rates', () => {
  expect(formatChartPercent(0)).toBe('0.00%');
  expect(formatChartPercent(100)).toBe('100.00%');
  expect(formatChartPercent(100 / 30000)).toBe('<0.01%');
  expect(formatChartPercent((100 * 29999) / 30000)).toBe('>99.99%');
  expect(formatChartPercent(100 / 3000, 1)).toBe('<0.1%');
  expect(formatChartPercent(99.99, 1)).toBe('>99.9%');
  expect(formatChartPercent(100 / 3)).toBe('33.33%');
});

it('uses request frequencies for the mean, median and nearest-rank P95', () => {
  const counts = new Map([
    ['99', 1],
    ['0', 10],
    ['9', 9],
  ]);
  expect(responseTimes(counts)).toEqual({ average: 9, median: 4.5, p95: 9 });
});

it('filters endpoint rankings and excludes untimed requests from latency only', () => {
  const old = { failures: 1, endpoints: { 'GET /tags': 1 }, durations: { '150': 1 } };
  const recent = { failures: 0, endpoints: { 'GET /tasks': 2 }, durations: { '0': 1 } };
  const history: UsageHistory = {
    today: '2026-12-28',
    hour: '2026-12-28T12:00:00Z',
    series: ['a', 'b'].map((id) => ({
      token_id: id,
      name: id,
      revoked: false,
      hours: [...Array(23).fill(0), 2],
      days: [1, ...Array(28).fill(0), 2],
      hourly: { 23: recent },
      daily: { 0: old, 29: recent },
    })),
  };
  const week = usageBreakdown(history, '', false, 7);
  expect([...week.tokens]).toEqual([
    ['a', 2],
    ['b', 2],
  ]);
  expect([...week.endpoints]).toEqual([['GET /tasks', 4]]);
  expect(week.failed).toBe(0);
  expect(week.errorRates.slice(-2)).toEqual([null, 0]);
  expect(week.times[5].average).toBeNull();
  expect(week.times[6].average).toBe(0);
  const month = usageBreakdown(history, 'a', false, 30);
  expect(month.failed).toBe(1);
  expect(month.errorRates[0]).toBe(100);
  expect(month.summary).toEqual({ average: 75, median: 75, p95: 150 });
  expect(month.endpoints.get('GET /tags')).toBe(1);
  expect([...usageBreakdown(history, 'b', true, 24).tokens]).toEqual([['b', 2]]);
});
