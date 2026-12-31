import { KeyRound, Layers, ListChecks, Tags } from 'lucide-react';
import { useEffect, useReducer, useState } from 'react';
import { api } from '../../shared/api';
import type { AccountLimits } from '../../shared/contracts';
import { loadErrorMessage } from '../../shared/errors';
import UsageMeter from './UsageMeter';

const resources = [
  ['workspaces', 'Workspaces', Layers],
  ['tasks', 'Tasks', ListChecks],
  ['tags', 'Tags', Tags],
  ['tokens', 'Personal access tokens', KeyRound],
] as const;

export default function AccountLimitsSettings() {
  const [limits, setLimits] = useState<AccountLimits>();
  const [error, setError] = useState('');
  const [version, reload] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    void api.accountLimits(signal).then(
      (data) => {
        if (!signal.aborted) setLimits(data);
      },
      (err: unknown) => {
        if (!signal.aborted)
          setError(loadErrorMessage(err, "We couldn't load your account limits."));
      },
    );
    return () => controller.abort();
  }, [version]);

  if (error) {
    return (
      <>
        <p className="account-description" role="alert">
          {error}
        </p>
        <button className="button secondary" onClick={reload}>
          Try again
        </button>
      </>
    );
  }
  if (!limits) {
    return (
      <p className="account-description" role="status">
        Loading your account limits…
      </p>
    );
  }

  return (
    <>
      <p className="account-description">Your current usage and account limits.</p>
      <ul className="account-limits">
        {resources.map(([key, label, Icon]) => {
          const { used, limit } = limits[key];
          return (
            <li key={key} className={used >= limit ? 'at-limit' : undefined}>
              <Icon size={20} aria-hidden="true" />
              <UsageMeter label={label} used={used} limit={limit} />
            </li>
          );
        })}
      </ul>
    </>
  );
}
