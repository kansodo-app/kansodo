import { inputText } from '../../shared/text';
import type { EditTaskFromResults } from '../tasks/TaskResult';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import UnsavedChanges, { requestLeave, type LeaveGuard } from './UnsavedChanges';
import type { ReactNode, RefObject } from 'react';
import TagSettings from '../tags/TagSettings';
import { clearTokenDraft, readTokenDraft } from './tokenVerification';
import DeveloperSettings from './DeveloperSettings';
import {
  Bell,
  CodeXml,
  Tags,
  Database,
  Gauge,
  LockKeyhole,
  Monitor,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react';
import Banner from '../../shared/ui/Banner';
import AccountLimitsSettings from './AccountLimitsSettings';
import DataSettings from './DataSettings';
import PreferencesSettings from './PreferencesSettings';
import SessionSettings from './SessionSettings';
import { api, changedFields } from '../../shared/api';
import { loadErrorMessage } from '../../shared/errors';
import { CurrentPasswordInput, ValidatedInput } from '../../shared/ui/fieldValidation';
import type {
  AccountProfile,
  Preferences,
  SidebarPreferences,
  Workspace,
} from '../../shared/contracts';
import { keycloak } from '../../shared/auth';
import { useActionFeedback } from '../../shared/useActionFeedback';

const sections = [
  { id: 'profile', label: 'Profile', icon: UserRound },
  { id: 'password', label: 'Password', icon: LockKeyhole },
  { id: 'preferences', label: 'Preferences', icon: SlidersHorizontal },
  { id: 'reminders', label: 'Reminders', icon: Bell },
  { id: 'tags', label: 'Tags', icon: Tags },
  { id: 'sessions', label: 'Active sessions', icon: Monitor },
  { id: 'developer', label: 'Developer', icon: CodeXml },
  { id: 'limits', label: 'Account limits', icon: Gauge },
  { id: 'data', label: 'Data', icon: Database },
] as const;
type Tab = (typeof sections)[number]['id'];

export default function AccountSettings({
  leaveGuard,
  onEditTask,
  onProfileSaved,
  onNotice,
  onSignedOutConfirmation,
  onSidebarPreview,
  onThemePreview,
  onPreferencesSaved,
  preferences,
  preferencesLoading,
  preferencesError,
  preferencesBanner,
  workspaces,
}: {
  leaveGuard?: RefObject<LeaveGuard | null>;
  onEditTask: EditTaskFromResults;
  onProfileSaved: (profile: AccountProfile) => void;
  onNotice: (message: string) => void;
  onSignedOutConfirmation: (message: string, tone?: 'warning' | 'success') => void;
  onSidebarPreview?: (preview: SidebarPreferences | undefined) => void;
  onThemePreview?: (theme: Preferences['theme'] | undefined) => void;
  onPreferencesSaved: (preferences: Preferences) => void;
  preferences: Preferences;
  preferencesLoading: boolean;
  preferencesError: string;
  preferencesBanner?: ReactNode;
  workspaces: Workspace[];
}) {
  const localGuard = useRef<LeaveGuard>(null);
  const guard = leaveGuard ?? localGuard;
  const emailGuard = useRef<LeaveGuard>(null);
  const [tokenDraft, setTokenDraft] = useState(readTokenDraft);
  useEffect(clearTokenDraft, []);
  const [tab, setTab] = useState<Tab>(() =>
    tokenDraft
      ? 'developer'
      : new URLSearchParams(location.search).get('section') === 'reminders'
        ? 'reminders'
        : 'profile',
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const previousTab = useRef(tab);
  const sectionTitle = sections.find((section) => section.id === tab)!.label;
  const [profile, setProfile] = useState<AccountProfile>({
    first_name: '',
    last_name: '',
    email: '',
  });
  const [names, setNames] = useState<Partial<Pick<AccountProfile, 'first_name' | 'last_name'>>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const actions = useActionFeedback(onNotice);
  const { busy, error, resetFeedback, perform } = actions;
  const [profileAction, setProfileAction] = useState<'name' | 'email'>('name');
  const [confirmationEmail, setConfirmationEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');

  useEffect(() => {
    if (tab !== 'profile' || !loading) return;
    const controller = new AbortController();
    api
      .account(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setProfile(data);
          setEmail(data.email);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setLoadError(loadErrorMessage(err, "We couldn't load your profile."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tab, loading]);

  function clearPasswords() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  }

  const waitingForPreferences =
    (tab === 'preferences' || tab === 'reminders') && preferencesLoading;
  // Leave initial page focus on main. On selection, Tab should enter the new form.
  useLayoutEffect(() => {
    if (previousTab.current !== tab) {
      previousTab.current = tab;
      heading.current?.focus({ preventScroll: true });
    } else if (waitingForPreferences || document.activeElement !== heading.current) {
      return;
    }
    // The loading message can be too short to scroll the heading into place.
    // Retry when the form arrives only if focus is still on that heading.
    // When navigation stacks above the form, leave room for fields above sticky actions.
    const stacked = window.matchMedia?.('(max-width: 1100px)').matches;
    heading.current?.scrollIntoView?.({ block: stacked ? 'start' : 'center' });
  }, [tab, waitingForPreferences]);

  function changeTab(value: Tab) {
    if (value === tab) return;
    requestLeave(guard.current, () => {
      if (value === 'profile' && loadError) {
        setLoadError('');
        setLoading(true);
      }
      setTab(value);
      resetFeedback();
      clearPasswords();
      setEmailPassword('');
    });
  }

  function nameField(field: 'first_name' | 'last_name', label: string, autoComplete: string) {
    return (
      <label>
        {label}
        <input
          autoComplete={autoComplete}
          value={names[field] ?? profile[field]}
          onChange={(event) => setNames({ ...names, [field]: inputText(event.target, 255) })}
        />
      </label>
    );
  }

  const nameChanges = changedFields(profile, {
    first_name: names.first_name?.trim() ?? profile.first_name,
    last_name: names.last_name?.trim() ?? profile.last_name,
  });
  const nameChanged = Object.keys(nameChanges).length > 0;
  const emailChanged = email.trim().toLowerCase() !== profile.email.toLowerCase();

  function saveProfile(afterSave?: () => void) {
    void perform(
      async () => {
        setProfileAction('name');
        const updated = await api.updateAccount(nameChanges);
        setNames({});
        setProfile(updated);
        if (!emailChanged) setEmail(updated.email);
        onProfileSaved(updated);
        // The saved profile is already displayed, even if a token refresh is unavailable.
        void keycloak.updateToken(-1).catch(() => {});
        afterSave?.();
      },
      'Profile updated.',
      "We couldn't save your profile.",
    );
  }

  function savePassword() {
    void perform(
      async () => {
        await api.changePassword(currentPassword, newPassword);
        clearPasswords();
        onSignedOutConfirmation('Password changed successfully. Sign in with your new password.');
        keycloak.clearToken();
      },
      '',
      "We couldn't change your password.",
    );
  }

  function confirmationMessage(address: string) {
    return `Email confirmation sent to ${address}. Confirm it, then refresh this page.`;
  }

  function saveEmail(afterSave?: () => void) {
    const requestedEmail = email.trim();
    void perform(
      async () => {
        setProfileAction('email');
        const updated = await api.updateEmail(requestedEmail, emailPassword);
        setProfile(updated);
        setEmail(updated.email);
        setEmailPassword('');
        onProfileSaved(updated);
        setConfirmationEmail(requestedEmail);
        afterSave?.();
      },
      afterSave ? confirmationMessage(requestedEmail) : '',
      "We couldn't send the confirmation email.",
    );
  }

  const bannerError = error || (tab === 'profile' ? loadError : '');

  return (
    <div>
      {(!preferencesError || (tab !== 'preferences' && tab !== 'reminders')) && preferencesBanner}
      {bannerError && (
        <Banner message={bannerError} onDismiss={error ? resetFeedback : undefined} />
      )}
      {tab === 'profile' && confirmationEmail && (
        <Banner
          tone="success"
          message={confirmationMessage(confirmationEmail)}
          onDismiss={() => setConfirmationEmail('')}
        />
      )}
      <div className="page-heading">
        <h1>Your account</h1>
      </div>
      <div className="account-layout">
        <nav className="account-nav" aria-label="Account settings">
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={`account-nav-item${tab === id ? ' selected' : ''}`}
              aria-pressed={tab === id}
              aria-controls="account-settings-content"
              disabled={busy}
              onClick={() => changeTab(id)}
            >
              <Icon size={18} aria-hidden="true" />
              {label}
            </button>
          ))}
        </nav>
        <section
          id="account-settings-content"
          className="account-card"
          aria-label={`${sectionTitle} settings`}
        >
          <h2 ref={heading} tabIndex={-1} className="account-section-title">
            {tab === 'data' ? 'Export tasks' : sectionTitle}
          </h2>
          {tab === 'tags' && (
            <TagSettings onEditTask={onEditTask} preferences={preferences} onNotice={onNotice} />
          )}
          {(tab === 'preferences' || tab === 'reminders') && (
            <PreferencesSettings
              key={tab}
              reminders={tab === 'reminders'}
              guard={guard}
              actions={actions}
              onSidebarPreview={onSidebarPreview}
              onThemePreview={onThemePreview}
              onPreferencesSaved={onPreferencesSaved}
              savedPreferences={preferences}
              loading={preferencesLoading}
              loadError={preferencesError}
              workspaces={workspaces}
            />
          )}
          {tab === 'sessions' && (
            <SessionSettings actions={actions} savedPreferences={preferences} />
          )}
          {tab === 'developer' && (
            <DeveloperSettings
              initialDraft={tokenDraft}
              onDraftLoaded={() => setTokenDraft(undefined)}
              workspaces={workspaces}
              preferences={preferences}
              onNotice={onNotice}
            />
          )}
          {tab === 'limits' && <AccountLimitsSettings />}
          {tab === 'data' && (
            <DataSettings actions={actions} onSignedOutConfirmation={onSignedOutConfirmation} />
          )}
          {tab === 'profile' &&
            (loading ? (
              <p className="account-description" role="status">
                Loading your profile…
              </p>
            ) : loadError ? (
              <p className="account-description">Profile details are unavailable.</p>
            ) : (
              <>
                <ValidatedForm onSubmit={() => saveProfile()}>
                  <p className="account-description">Update your name. Both fields are optional.</p>
                  <fieldset className="editor-fields" disabled={busy}>
                    <div className="form-row">
                      {nameField('first_name', 'First name', 'given-name')}
                      {nameField('last_name', 'Last name', 'family-name')}
                    </div>
                  </fieldset>
                  <div className="account-actions">
                    {nameChanged && (
                      <UnsavedChanges
                        guard={guard}
                        actions={actions}
                        nextGuard={emailGuard}
                        subject="profile name"
                        onSave={saveProfile}
                        onDiscard={() => setNames({})}
                      />
                    )}
                    <SubmitButton className="button primary" disabled={busy || !nameChanged}>
                      {busy && profileAction === 'name' ? 'Saving…' : 'Save changes'}
                    </SubmitButton>
                  </div>
                </ValidatedForm>
                <ValidatedForm className="account-email-form" onSubmit={() => saveEmail()}>
                  <h3>Email address</h3>
                  <p className="account-description">
                    Confirm your new email to complete the change.
                  </p>
                  <fieldset className="editor-fields" disabled={busy}>
                    <ValidatedInput
                      label="Email"
                      missing="Enter your email address."
                      invalid="Enter a valid email address, like alex@example.com."
                      type="email"
                      maxLength={254}
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                    <CurrentPasswordInput value={emailPassword} onChange={setEmailPassword} />
                  </fieldset>
                  <div className="account-actions">
                    {emailChanged && (
                      <UnsavedChanges
                        guard={nameChanged ? emailGuard : guard}
                        actions={actions}
                        subject="email address"
                        question="Send a confirmation email before leaving?"
                        saveLabel="Update email"
                        busyLabel="Sending…"
                        onSave={saveEmail}
                        onDiscard={() => {
                          setEmail(profile.email);
                          setEmailPassword('');
                        }}
                      />
                    )}
                    <SubmitButton className="button primary" disabled={busy || !emailChanged}>
                      {busy && profileAction === 'email' ? 'Sending…' : 'Update email'}
                    </SubmitButton>
                  </div>
                </ValidatedForm>
              </>
            ))}
          {tab === 'password' && (
            <ValidatedForm onSubmit={savePassword}>
              <p className="account-description">
                Choose a new password with at least 12 characters.
              </p>
              <fieldset className="editor-fields" disabled={busy}>
                <CurrentPasswordInput value={currentPassword} onChange={setCurrentPassword} />
                <ValidatedInput
                  label="New password"
                  missing="Enter a new password."
                  invalid="Use at least 12 characters for your new password."
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={1024}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
                <ValidatedInput
                  label="Confirm new password"
                  missing="Confirm your new password."
                  error={newPassword !== confirmPassword ? "Your new passwords don't match." : ''}
                  type="password"
                  autoComplete="new-password"
                  maxLength={1024}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </fieldset>
              <div className="account-actions">
                {(currentPassword || newPassword || confirmPassword) && (
                  <UnsavedChanges
                    guard={guard}
                    actions={actions}
                    subject="password"
                    question="Changing your password will sign you out. Change it now?"
                    saveLabel="Change password"
                    busyLabel="Changing…"
                    onSave={savePassword}
                    onDiscard={clearPasswords}
                  />
                )}
                <SubmitButton className="button primary" disabled={busy}>
                  {busy ? 'Changing…' : 'Change password'}
                </SubmitButton>
              </div>
            </ValidatedForm>
          )}
        </section>
      </div>
    </div>
  );
}
