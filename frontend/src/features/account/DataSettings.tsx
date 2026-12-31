import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useState } from 'react';
import { Download } from 'lucide-react';
import { CurrentPasswordInput, ValidatedInput } from '../../shared/ui/fieldValidation';
import { api } from '../../shared/api';
import { keycloak } from '../../shared/auth';
import type { ActionFeedback } from '../../shared/useActionFeedback';

export default function DataSettings({
  actions,
  onSignedOutConfirmation,
}: {
  actions: ActionFeedback;
  onSignedOutConfirmation: (message: string, tone?: 'warning' | 'success') => void;
}) {
  const [dataAction, setDataAction] = useState<'export' | 'delete'>('export');
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const { busy, setError, resetFeedback, perform } = actions;

  function exportAccount() {
    void perform(
      async () => {
        setDataAction('export');
        const data = await api.exportAccount();
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = 'kansodo-tasks.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      'Tasks exported.',
      "We couldn't export your tasks.",
    );
  }

  function deleteAccount() {
    if (confirmation !== 'DELETE') {
      setError('Type DELETE to confirm account deletion.');
      return;
    }
    void perform(
      async () => {
        setDataAction('delete');
        setPassword('');
        const outcome = await api.deleteAccount(password, confirmation);
        setConfirmation('');
        window.history.replaceState(null, '', '/');
        if (outcome.status === 'completed') {
          onSignedOutConfirmation('Account deleted.');
        } else if (outcome.status === 'pending') {
          onSignedOutConfirmation(
            `Account deletion is in progress and cannot be cancelled. Reference: ${outcome.reference}`,
            'warning',
          );
        } else {
          const reference = outcome.reference ? ` Reference: ${outcome.reference}` : '';
          onSignedOutConfirmation(
            `We couldn't confirm the outcome of your deletion request. Do not resubmit. Contact support if you need help.${reference}`,
            'warning',
          );
        }
        keycloak.clearToken();
      },
      '',
      "We couldn't delete your account.",
    );
  }

  return (
    <>
      <p className="account-description">
        Download all your workspaces and tasks, including completed tasks, as a JSON file.
      </p>
      <button className="button secondary" disabled={busy} onClick={exportAccount}>
        <Download size={16} aria-hidden="true" />
        {busy && dataAction === 'export' ? 'Exporting…' : 'Export'}
      </button>
      <div className="account-danger-zone">
        <h2 className="account-section-title">Delete account</h2>
        <p className="account-description">
          Permanently delete your account, workspaces and tasks. This cannot be undone.
        </p>
        {deleting ? (
          <ValidatedForm onSubmit={deleteAccount}>
            <fieldset className="editor-fields" disabled={busy}>
              <CurrentPasswordInput value={password} onChange={setPassword} />
              <ValidatedInput
                label="Type DELETE to confirm"
                missing="Type DELETE to confirm account deletion."
                autoComplete="off"
                spellCheck={false}
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
              />
            </fieldset>
            <div className="account-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setDeleting(false);
                  setPassword('');
                  setConfirmation('');
                  resetFeedback();
                }}
              >
                Cancel
              </button>
              <SubmitButton
                className="button danger"
                disabled={busy || confirmation !== 'DELETE' || !password}
              >
                {busy && dataAction === 'delete' ? 'Deleting…' : 'Permanently delete account'}
              </SubmitButton>
            </div>
          </ValidatedForm>
        ) : (
          <button
            className="button danger-outline"
            disabled={busy}
            onClick={() => {
              setDeleting(true);
              resetFeedback();
            }}
          >
            Delete account
          </button>
        )}
      </div>
    </>
  );
}
