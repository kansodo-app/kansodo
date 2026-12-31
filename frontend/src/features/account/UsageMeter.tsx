export default function UsageMeter({
  label,
  used,
  limit,
  unit,
}: {
  label: string;
  used: number;
  limit: number;
  unit?: string;
}) {
  const value = Math.min(used, limit);
  const count = used.toLocaleString();
  const maximum = limit.toLocaleString() + (unit ? ` ${unit}` : '');

  return (
    <>
      <div className="limit-heading">
        <strong>{label}</strong>
        <span>
          <strong>{count}</strong> of {maximum}
        </span>
      </div>
      <div
        className="limit-track"
        role="meter"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuetext={`${count} of ${maximum}`}
      >
        <div style={{ width: `${(value / limit) * 100}%` }} />
      </div>
    </>
  );
}
