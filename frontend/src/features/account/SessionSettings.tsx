import { useEffect, useReducer, useState } from 'react';
import { Monitor } from 'lucide-react';
import { api } from '../../shared/api';
import { loadErrorMessage } from '../../shared/errors';
import type { AccountSession, Preferences } from '../../shared/contracts';
import { formatTimestamp } from '../../shared/dates';
import type { ActionFeedback } from '../../shared/useActionFeedback';

export default function SessionSettings({
  actions,
  savedPreferences,
}: {
  actions: ActionFeedback;
  savedPreferences: Preferences;
}) {
  const [sessions, setSessions] = useState<AccountSession[] | 'loading' | 'failed'>('loading');
  const [version, reload] = useReducer((value: number) => value + 1, 0);
  const { busy, perform, setError } = actions;

  useEffect(() => {
    const controller = new AbortController();
    setSessions('loading');
    setError('');
    void api
      .sessions(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setSessions(data);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setSessions('failed');
        setError(loadErrorMessage(err, "We couldn't load your sessions."));
      });
    return () => controller.abort();
  }, [version, setError]);

  function signOut(id?: string) {
    void perform(
      async () => {
        await api.signOutSessions(id);
        setSessions((items) =>
          Array.isArray(items)
            ? items.filter((item) => (id ? item.id !== id : item.current))
            : items,
        );
      },
      id ? 'Session signed out.' : 'Other sessions signed out.',
      id
        ? "We couldn't sign you out of this session."
        : "We couldn't sign you out of your other sessions.",
    );
  }

  const refresh = (
    <button className="button secondary" disabled={busy} onClick={reload}>
      Refresh
    </button>
  );

  return (
    <>
      {sessions === 'loading' ? (
        <p className="account-description" role="status">
          Loading your sessions…
        </p>
      ) : sessions === 'failed' ? (
        <>
          <p className="account-description">These settings are unavailable.</p>
          {refresh}
        </>
      ) : (
        <>
          <p className="account-description">Devices currently signed in to your account.</p>
          <div className="account-session-actions">
            {refresh}
            <button
              className="button secondary"
              disabled={busy || !sessions.some((s) => !s.current)}
              onClick={() => signOut()}
            >
              Sign out other sessions
            </button>
          </div>
          {sessions.length === 0 ? (
            <p className="account-description">No active sessions found.</p>
          ) : (
            <ul className="account-sessions">
              {[...sessions]
                .sort(
                  (a, b) =>
                    Number(b.current) - Number(a.current) ||
                    Date.parse(b.last_access) - Date.parse(a.last_access),
                )
                .map((session) => (
                  <li key={session.id}>
                    <Monitor size={20} aria-hidden="true" />
                    <div className="account-session-details">
                      <strong>
                        {session.browser} · {session.device}
                      </strong>
                      {session.current && <span className="session-current">Current session</span>}
                      <p>{session.ip_address}</p>
                      <p>
                        Signed in {formatTimestamp(session.started, savedPreferences)}
                        <br />
                        Last active {formatTimestamp(session.last_access, savedPreferences)}
                      </p>
                    </div>
                    {!session.current && (
                      <button
                        className="button secondary"
                        disabled={busy}
                        onClick={() => signOut(session.id)}
                      >
                        Sign out session
                      </button>
                    )}
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
