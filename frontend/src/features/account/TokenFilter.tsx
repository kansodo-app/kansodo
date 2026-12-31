import { KeyRound } from 'lucide-react';

export type TokenOptions = ReadonlyMap<string, { name: string; revoked: boolean }>;

export function RevokedBadge() {
  return (
    <span className="token-badge" data-tone="revoked">
      Revoked
    </span>
  );
}

export default function TokenFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: TokenOptions;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="select-control token-filter">
      <KeyRound size={16} aria-hidden="true" />
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">All tokens</option>
        {Array.from(options, ([id, { name, revoked }]) => (
          <option key={id} value={id}>
            {revoked ? `Revoked · ${name}` : name}
          </option>
        ))}
      </select>
    </label>
  );
}
