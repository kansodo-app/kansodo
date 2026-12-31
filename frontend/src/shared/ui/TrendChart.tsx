import { useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

type Cursor = { index: number; left: number; top: number };

// Reserve 0% and 100% for exact results, even when a rare event rounds away.
export function formatChartPercent(value: number, digits: 0 | 1 | 2 = 2) {
  const rounded = value.toFixed(digits);
  const step = 10 ** -digits;
  if (value > 0 && Number(rounded) === 0) return `<${step}%`;
  if (value < 100 && Number(rounded) === 100) return `>${100 - step}%`;
  return rounded + '%';
}

export default function TrendChart<K extends string>({
  visible,
  buckets,
  labels,
  label,
  unit = '',
  children,
}: {
  visible: readonly K[];
  buckets: (Record<K, number | null> & { axis: string; label: string })[];
  labels: Record<K, string>;
  label: string;
  unit?: string;
  children?: ReactNode;
}) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const active = Math.min(cursor?.index ?? Infinity, buckets.length - 1);
  const current = buckets[active];
  const values = buckets.flatMap((bucket) => visible.map((key) => bucket[key] ?? 0));
  const max = Math.ceil(Math.max(2, ...values) / 2) * 2;
  const x = (i: number) => (buckets.length === 1 ? 50 : (i * 100) / (buckets.length - 1));
  const y = (value: number) => 100 - (100 * value) / max;
  // Missing samples break the line. Render isolated observations as points.
  function segments(key: K) {
    const runs: number[][] = [];
    buckets.forEach((bucket, i) => {
      if (bucket[key] == null) return;
      if (buckets[i - 1]?.[key] == null) runs.push([]);
      runs[runs.length - 1].push(i);
    });
    return runs;
  }
  function track(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const left = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const index = Math.round(left * (buckets.length - 1));
    setCursor({
      index,
      left: left * 100,
      top: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    });
  }

  function focusPoint(index: number) {
    setCursor({ index, left: x(index), top: 24 });
  }

  return (
    <div className="activity-chart">
      {children}
      <div
        className="trend-frame"
        role="group"
        tabIndex={0}
        aria-label={`${label}. Use the left and right arrow keys to explore values.`}
        onPointerMove={track}
        onPointerDown={track}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') setCursor(null);
        }}
        onPointerCancel={() => setCursor(null)}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) focusPoint(active);
        }}
        onBlur={() => setCursor(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setCursor(null);
            return;
          }
          const last = buckets.length - 1;
          const positions: Record<string, number> = {
            ArrowLeft: Math.max(0, active - 1),
            ArrowRight: Math.min(last, active + 1),
            Home: 0,
            End: last,
          };
          if (event.key in positions) {
            event.preventDefault();
            focusPoint(positions[event.key]);
          }
        }}
      >
        {[max, max / 2, 0].map((n) => (
          <div key={n} className="trend-level" style={{ top: y(n) + '%' }}>
            <span>
              {n}
              {unit}
            </span>
          </div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {visible.map((key) =>
            segments(key).map((run) => (
              <polyline
                key={key + run[0]}
                vectorEffect="non-scaling-stroke"
                fill="none"
                stroke={`var(--${key})`}
                strokeWidth={run.length === 1 ? 6 : 2.5}
                strokeDasharray={key === 'created' || key === 'median' ? '5 4' : undefined}
                strokeLinecap={run.length === 1 ? 'round' : undefined}
                points={(run.length === 1 ? [run[0], run[0]] : run)
                  .map((i) => x(i) + ',' + y(buckets[i][key]!))
                  .join(' ')}
              />
            )),
          )}
        </svg>
        {(cursor || buckets.length === 1) && (
          <span className="trend-point" style={{ left: x(active) + '%' }}>
            {visible.map(
              (key) =>
                current[key] != null && (
                  <i key={key} data-series={key} style={{ top: y(current[key]!) + '%' }} />
                ),
            )}
          </span>
        )}
        {cursor && (
          <div
            role="tooltip"
            aria-live="polite"
            className="trend-tooltip"
            style={
              {
                '--cursor-x': cursor.left + '%',
                '--offset-x': cursor.left > 50 ? 'calc(-100% - 12px)' : '12px',
                '--offset-y': cursor.top > 110 ? 'calc(-100% - 10px)' : '10px',
                top: cursor.top,
              } as CSSProperties
            }
          >
            <strong>{current.label}</strong>
            {visible.map((key) => (
              <span key={key} data-series={key}>
                {labels[key]}{' '}
                <b>
                  {current[key] == null
                    ? '—'
                    : unit === '%'
                      ? formatChartPercent(current[key])
                      : current[key] + unit}
                </b>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="trend-dates">
        {[...new Set([0, Math.floor(buckets.length / 2), buckets.length - 1])].map((index) => (
          <span key={index} style={{ left: x(index) + '%' }}>
            {buckets[index].axis}
          </span>
        ))}
      </div>
    </div>
  );
}
