import { useState } from 'react';
import { developerBasePath, type UsageHistory } from '../../shared/api';
import type { Preferences } from '../../shared/contracts';
import { activityTimeOptions, millisecondsPerDay } from '../../shared/dates';
import TrendChart, { formatChartPercent } from '../../shared/ui/TrendChart';
import TokenFilter, { RevokedBadge, type TokenOptions } from './TokenFilter';
import { usageBreakdown } from './usage';

const metrics = ['average', 'median', 'p95'] as const;
const labels = { average: 'Average', median: 'Median', p95: '95th percentile' };

function endpointLabel(key: string) {
  const [method, path] = key.split(' ');
  if (!path?.startsWith('/')) return key;
  if (path === developerBasePath || path.startsWith(developerBasePath + '/')) return key;
  return `${method} ${developerBasePath}${path}`;
}

function Rankings({
  counts,
  total,
  options,
}: {
  counts: Map<string, number>;
  total: number;
  options?: TokenOptions;
}) {
  const rows = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 5);
  return (
    <div className="usage-ranking">
      <div>
        <h3>{options ? 'Top tokens' : 'Top endpoints'}</h3>
        <small>Requests</small>
      </div>
      {!rows.length && <p className="account-description">No endpoint data for this period.</p>}
      <ol>
        {rows.map(([key, count]) => (
          <li key={key}>
            <div>
              {options ? (
                <span className="token-name-with-status">
                  <span>{options.get(key)?.name ?? key}</span>
                  {options.get(key)?.revoked && <RevokedBadge />}
                </span>
              ) : (
                <code>{endpointLabel(key)}</code>
              )}
              <span>
                {count.toLocaleString()}{' '}
                <small>{formatChartPercent((100 * count) / total, 1)}</small>
              </span>
            </div>
            <div className="usage-track" aria-hidden="true">
              <i style={{ width: (100 * count) / rows[0][1] + '%' }} />
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const ranges = ['24 hours', '7 days', '30 days'] as const;
type Range = (typeof ranges)[number];
export default function UsageChart({
  history,
  options,
  preferences,
}: {
  history: UsageHistory;
  options: TokenOptions;
  preferences: Preferences;
}) {
  const [range, setRange] = useState<Range>('30 days');
  const [token, setToken] = useState('');
  const selected = options.has(token) ? token : '';
  const hourly = range === '24 hours';
  const length = hourly ? 24 : range === '7 days' ? 7 : 30;
  const { values, endpoints, tokens, summary, times, failed, errorRates } = usageBreakdown(
    history,
    selected,
    hourly,
    length,
  );
  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(...values);
  const end = Date.parse(hourly ? history.hour : history.today);
  const step = hourly ? 3_600_000 : millisecondsPerDay;
  const monthDay: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  const axis = hourly
    ? activityTimeOptions(preferences.timezone, preferences.time_format)
    : { ...monthDay, timeZone: 'UTC' };
  const short = new Intl.DateTimeFormat('en-US', axis);
  const long = new Intl.DateTimeFormat('en-US', {
    ...monthDay,
    ...axis,
    ...(hourly ? { timeZoneName: 'short' } : { weekday: 'short' }),
  });
  const buckets = values.map((requests, i) => {
    const date = new Date(end - (length - 1 - i) * step);
    return {
      axis: short.format(date),
      label: long.format(date),
      requests,
      errors: errorRates[i],
      ...times[i],
    };
  });
  return (
    <>
      <div className="token-activity-heading">
        <h3>Usage history</h3>
        <div className="token-filters">
          <TokenFilter
            label="Filter usage by token"
            value={selected}
            options={options}
            onChange={setToken}
          />
          <div className="usage-range" role="group" aria-label="Time range">
            {ranges.map((item) => (
              <button key={item} aria-pressed={range === item} onClick={() => setRange(item)}>
                {item}
              </button>
            ))}
          </div>
        </div>
      </div>
      <dl className="usage-stats">
        <div>
          <dt>Total requests</dt>
          <dd>{total.toLocaleString()}</dd>
        </div>
        <div>
          <dt>{hourly ? 'Hourly' : 'Daily'} average</dt>
          <dd>{Math.round(total / length).toLocaleString()}</dd>
        </div>
        <div>
          <dt>Peak {hourly ? 'hour' : 'day'}</dt>
          <dd>{peak.toLocaleString()}</dd>
        </div>
      </dl>
      {peak ? (
        <div className="usage-trend">
          <TrendChart
            key={range + selected}
            visible={['requests']}
            labels={{ requests: 'Requests' }}
            label={hourly ? 'Hourly API requests' : 'Daily API requests'}
            buckets={buckets}
          />
        </div>
      ) : (
        <p role="status" className="account-description account-empty">
          No requests in this period.
        </p>
      )}
      {total > 0 && (
        <>
          <div className="usage-errors usage-trend">
            <div className="token-activity-heading">
              <h3>Success and error rate</h3>
            </div>
            <dl className="usage-stats">
              <div>
                <dt data-series="success">Success rate</dt>
                <dd>{formatChartPercent((100 * (total - failed)) / total)}</dd>
              </div>
              <div>
                <dt data-series="errors">Error rate</dt>
                <dd>{formatChartPercent((100 * failed) / total)}</dd>
              </div>
              <div>
                <dt>Failed requests</dt>
                <dd>{failed.toLocaleString()}</dd>
              </div>
            </dl>
            <TrendChart
              key={range + selected}
              visible={['errors']}
              labels={{ errors: 'Error rate' }}
              label="API error rate"
              unit="%"
              buckets={buckets}
            />
          </div>
          <div className="usage-response usage-trend">
            <div className="token-activity-heading">
              <h3>Response time</h3>
            </div>
            {summary.average == null ? (
              <p className="account-description">No response times recorded for this period.</p>
            ) : (
              <>
                <dl className="usage-stats">
                  {metrics.map((key) => (
                    <div key={key}>
                      <dt data-series={key}>{labels[key]}</dt>
                      <dd>
                        {summary[key]} <small>ms</small>
                      </dd>
                    </div>
                  ))}
                </dl>
                <TrendChart
                  key={range + selected}
                  visible={metrics}
                  labels={{ ...labels, p95: 'P95' }}
                  label="API response time"
                  unit=" ms"
                  buckets={buckets}
                />
              </>
            )}
          </div>
          <div className="usage-rankings">
            <Rankings counts={endpoints} total={total} />
            {!selected && <Rankings counts={tokens} total={total} options={options} />}
          </div>
        </>
      )}
    </>
  );
}
