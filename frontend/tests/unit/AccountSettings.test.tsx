import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AccountSettings from '../../src/features/account/AccountSettings';
import { api } from '../../src/shared/api';
import { defaultPreferences } from '../../src/shared/contracts';
import { ReauthenticationRequired, requestError } from '../../src/shared/errors';
import { keycloak } from '../../src/shared/auth';
import { deferred } from './setup';

vi.mock(import('../../src/shared/api'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, api: vi.mockObject(original.api) };
});
vi.mock('../../src/shared/auth', () => ({
  keycloak: {
    updateToken: vi.fn(),
    clearToken: vi.fn(),
  },
}));
const accountProps = {
  onEditTask: vi.fn(),
  preferences: defaultPreferences,
  preferencesLoading: false,
  preferencesError: '',
  workspaces: [],
  onProfileSaved: vi.fn(),
  onPreferencesSaved: vi.fn(),
  onSignedOutConfirmation: vi.fn(),
  onNotice: vi.fn(),
};
const personal = {
  id: 'personal',
  name: 'Personal',
  color: 'terracotta',
  icon: 'home',
  is_primary: true,
  open_count: 0,
} as const;
const work = {
  ...personal,
  id: 'work',
  name: 'Work',
  color: 'sage',
  icon: 'briefcase',
  is_primary: false,
} as const;

const profile = {
  first_name: 'Alex',
  last_name: 'Green',
  email: 'alex@example.com',
};
beforeEach(() => {
  vi.resetAllMocks();
  delete keycloak.tokenParsed;
  vi.mocked(keycloak.updateToken).mockResolvedValue(true);
  vi.mocked(api.account).mockResolvedValue(profile);
});

it('previews defaults, restores unsaved edits on undo, and saves only on submit', async () => {
  const user = userEvent.setup();
  vi.mocked(api.savePreferences).mockResolvedValue(defaultPreferences);
  render(
    <AccountSettings
      {...accountProps}
      workspaces={[personal, work]}
      preferences={{
        ...defaultPreferences,
        theme: 'dark',
        preferred_workspace_id: 'work',
        hidden_sidebar_views: ['analytics'],
      }}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const density = screen.getByLabelText('List density');
  await user.selectOptions(density, 'compact');
  const reset = screen.getByRole('button', { name: 'Reset to defaults' });
  await user.click(reset);
  expect(density).toHaveValue('comfortable');
  expect(screen.getByLabelText('Appearance')).toHaveValue('light');
  expect(screen.getByLabelText('Preferred workspace')).toHaveValue('');
  await user.click(screen.getByRole('button', { name: 'Undo reset' }));
  expect(density).toHaveValue('compact');
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark');
  await user.click(reset);
  expect(api.savePreferences).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  const resetPayload: Partial<typeof defaultPreferences> = { ...defaultPreferences };
  delete resetPayload.email_reminders;
  delete resetPayload.email_workspace;
  delete resetPayload.email_priority;
  delete resetPayload.email_tags;
  delete resetPayload.email_description;
  delete resetPayload.default_timed_reminder;
  delete resetPayload.default_all_day_reminder;
  expect(api.savePreferences).toHaveBeenCalledExactlyOnceWith(resetPayload);
});

it('names the failed action when a preference save has no useful error detail', async () => {
  const user = userEvent.setup();
  vi.mocked(api.savePreferences).mockRejectedValueOnce(new Error(requestError));
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('List density'), 'compact');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save your preferences.");
});

it('reconciles a preference draft after its selected workspace is deleted', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<AccountSettings {...accountProps} workspaces={[personal, work]} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Preferred workspace'), 'work');
  rerender(
    <AccountSettings
      {...accountProps}
      workspaces={[personal]}
      preferences={{ ...defaultPreferences, preferred_workspace_id: 'personal' }}
    />,
  );
  expect(screen.getByLabelText('Preferred workspace')).toHaveValue('personal');
});

it('ignores a late sessions failure after switching sections', async () => {
  const user = userEvent.setup();
  const { promise, reject: fail } = deferred<never>();
  vi.mocked(api.sessions).mockReturnValueOnce(promise);
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Active sessions' }));
  const signal = vi.mocked(api.sessions).mock.calls[0][0];
  await user.click(screen.getByRole('button', { name: 'Data' }));
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    fail(new Error('Old section failed.'));
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
});

it('uses parent preferences on repeated visits and preserves a draft during revalidation', async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <AccountSettings
      {...accountProps}
      preferences={{ ...defaultPreferences, default_priority: 'high' }}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(screen.getByLabelText('Default priority')).toHaveValue('high');
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Default priority'), 'low');
  rerender(
    <AccountSettings
      {...accountProps}
      preferences={{ ...defaultPreferences, default_priority: 'medium' }}
    />,
  );
  expect(screen.getByLabelText('Default priority')).toHaveValue('low');
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(screen.getByLabelText('Default priority')).toHaveValue('medium');
});

it('waits for parent preferences and exposes a parent load failure without editable defaults', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<AccountSettings {...accountProps} preferencesLoading />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(screen.getByRole('status')).toHaveTextContent('Loading your preferences');
  expect(screen.queryByLabelText('Default priority')).not.toBeInTheDocument();
  rerender(<AccountSettings {...accountProps} preferencesError="Preferences unavailable" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Preferences unavailable');
  expect(screen.queryByLabelText('Default priority')).not.toBeInTheDocument();
  rerender(
    <AccountSettings
      {...accountProps}
      preferences={{ ...defaultPreferences, default_priority: 'high' }}
    />,
  );
  expect(screen.getByLabelText('Default priority')).toHaveValue('high');
});

it('loads and saves the preferred workspace and task defaults and keeps edits when saving fails', async () => {
  const user = userEvent.setup();
  const onPreferencesSaved = vi.fn();
  vi.mocked(api.savePreferences)
    .mockRejectedValueOnce(new Error('Try again later'))
    .mockImplementationOnce(async (data) => ({ ...defaultPreferences, ...data }));
  render(
    <AccountSettings
      {...accountProps}
      onPreferencesSaved={onPreferencesSaved}
      workspaces={[personal, work]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(await screen.findByLabelText('Default task view')).toHaveDisplayValue('My tasks');
  expect(screen.getByLabelText('List density')).toHaveValue('comfortable');
  expect(screen.getByLabelText('Description preview')).toHaveValue('show');
  await user.selectOptions(screen.getByLabelText('List density'), 'compact');
  await user.selectOptions(screen.getByLabelText('Description preview'), 'hide');
  const workspace = screen.getByLabelText('Preferred workspace');
  expect(workspace).toHaveValue('');
  await user.selectOptions(workspace, 'work');
  await user.selectOptions(screen.getByLabelText('Default task view'), 'upcoming');
  await user.selectOptions(screen.getByLabelText('Default sort order'), 'due');
  await user.selectOptions(screen.getByLabelText('Default priority'), 'high');
  const timezone = screen.getByRole('combobox', { name: 'Timezone' });
  await user.click(timezone);
  await user.paste('new york');
  await user.click(screen.getByRole('option', { name: 'America/New York' }));
  await user.selectOptions(screen.getByLabelText('Week starts on'), 'wednesday');
  const dateFormat = screen.getByLabelText('Date format');
  expect(dateFormat).toHaveDisplayValue('Jan 31, 2026');
  expect(dateFormat).not.toHaveAccessibleDescription();
  await user.selectOptions(dateFormat, 'DD/MM/YYYY');
  expect(dateFormat).toHaveDisplayValue('31/01/2026');
  expect(dateFormat).not.toHaveAccessibleDescription();
  expect(screen.getByLabelText('Time format')).toHaveValue('24h');
  await user.selectOptions(screen.getByLabelText('Time format'), '12h');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try again later');
  expect(workspace).toHaveValue('work');
  expect(screen.getByLabelText('Default task view')).toHaveValue('upcoming');
  expect(timezone).toHaveValue('America/New York');
  expect(screen.getByLabelText('Week starts on')).toHaveValue('wednesday');
  expect(screen.getByLabelText('Date format')).toHaveValue('DD/MM/YYYY');
  expect(screen.getByLabelText('List density')).toHaveValue('compact');
  expect(screen.getByLabelText('Description preview')).toHaveValue('hide');
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  expect(accountProps.onNotice).toHaveBeenLastCalledWith('Preferences saved.');
  expect(api.savePreferences).toHaveBeenCalledTimes(2);
  const [initial, retry] = vi.mocked(api.savePreferences).mock.calls;
  expect(retry).toEqual(initial);
  expect(onPreferencesSaved).toHaveBeenCalledWith({
    ...defaultPreferences,
    preferred_workspace_id: 'work',
    default_view: 'upcoming',
    default_sort: 'due',
    default_priority: 'high',
    timezone: 'America/New_York',
    week_starts_on: 'wednesday',
    date_format: 'DD/MM/YYYY',
    time_format: '12h',
    list_density: 'compact',
    show_description_preview: false,
  });
});

it('groups preferences inline with one save action', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await screen.findByRole('group', { name: 'Display' });
  for (const [section, label] of [
    ['Display', 'List density'],
    ['Date and time', 'Timezone'],
    ['Task defaults', 'Default priority'],
    ['Recurring tasks', 'Default overdue behavior'],
    ['Sidebar', 'Show Today in sidebar'],
  ]) {
    const group = screen.getByRole('group', { name: section });
    expect(within(group).getByLabelText(label)).toBeVisible();
  }
  expect(screen.getByRole('button', { name: 'Save preferences' })).toBeVisible();
});

it('searches timezones with the keyboard and discards an unfinished search', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const timezone = await screen.findByRole('combobox', { name: 'Timezone' });
  expect(timezone).toHaveValue('UTC');
  await user.click(timezone);
  await user.paste('no such zone');
  expect(screen.queryAllByRole('option', { name: /America/ })).toHaveLength(0);
  expect(screen.getByText('No timezones found.')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(timezone).toHaveValue('UTC');
  await user.click(timezone);
  await user.keyboard('london');
  await user.keyboard('{ArrowDown}{Enter}');
  expect(timezone).toHaveValue('Europe/London');
  expect(api.savePreferences).not.toHaveBeenCalled();
  await user.click(timezone);
  const selected = screen.getByRole('option', { name: 'Europe/London', selected: true });
  expect(timezone).toHaveAttribute('aria-activedescendant', selected.id);
  await user.keyboard('{Enter}');
  expect(timezone).toHaveValue('Europe/London');
  await user.click(timezone);
  await user.paste('tokyo');
  await user.tab();
  expect(timezone).toHaveValue('Europe/London');
});

const session = {
  id: 'other',
  browser: 'Firefox',
  device: 'Linux',
  ip_address: '192.0.2.1',
  started: '2026-10-31T12:00:00Z',
  last_access: '2026-10-31T12:00:00Z',
  current: false,
};

it('hides stale sessions on refresh failure and allows retry', async () => {
  const user = userEvent.setup();
  vi.mocked(api.sessions)
    .mockResolvedValueOnce([session])
    .mockRejectedValueOnce(new Error('Session service unavailable.'))
    .mockResolvedValueOnce([]);
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Active sessions' }));
  expect(await screen.findByRole('button', { name: 'Sign out session' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Session service unavailable.');
  expect(screen.queryByRole('button', { name: 'Sign out session' })).not.toBeInTheDocument();
  expect(api.signOutSessions).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('No active sessions found.')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps failed revocations retryable and preserves the current session when signing out others', async () => {
  const user = userEvent.setup();
  vi.mocked(api.sessions).mockResolvedValue([
    { ...session, id: 'third' },
    { ...session, last_access: '2026-10-31T12:00:00.100Z' },
    { ...session, id: 'current', current: true, last_access: '2026-10-30T12:00:00Z' },
  ]);
  vi.mocked(api.signOutSessions)
    .mockRejectedValueOnce(new Error('Session service unavailable.'))
    .mockResolvedValue(undefined);
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Active sessions' }));
  const current = (await screen.findByText('Current session')).closest('li')!;
  expect(screen.getAllByRole('listitem')[0]).toBe(current);
  expect(within(current).queryByRole('button')).not.toBeInTheDocument();
  const mostRecent = screen.getAllByRole('button', { name: 'Sign out session' })[0];
  await user.click(mostRecent);
  expect(await screen.findByRole('alert')).toHaveTextContent('Session service unavailable.');
  expect(api.signOutSessions).toHaveBeenCalledExactlyOnceWith('other');
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(accountProps.onNotice).not.toHaveBeenCalled();
  expect(mostRecent).toBeEnabled();
  await user.click(mostRecent);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(api.signOutSessions).toHaveBeenLastCalledWith('other');
  expect(accountProps.onNotice).toHaveBeenLastCalledWith('Session signed out.');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Sign out other sessions' }));
  expect(api.signOutSessions).toHaveBeenLastCalledWith(undefined);
  expect(accountProps.onNotice).toHaveBeenLastCalledWith('Other sessions signed out.');
  expect(screen.getAllByRole('listitem')).toEqual([current]);
  expect(screen.getByRole('button', { name: 'Sign out other sessions' })).toBeDisabled();
});

it('requires explicit deletion confirmation, supports cancellation, and keeps the user signed in after failure', async () => {
  const user = userEvent.setup();
  vi.mocked(api.deleteAccount)
    .mockRejectedValueOnce(new Error('Your current password is incorrect.'))
    .mockResolvedValueOnce({ status: 'completed' });
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Data' }));
  expect(screen.queryByLabelText('Type DELETE to confirm')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'private' } });
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), {
    target: { value: 'delete' },
  });
  expect(screen.getByRole('button', { name: 'Permanently delete account' })).toBeDisabled();
  expect(api.deleteAccount).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  expect(screen.getByLabelText('Current password')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'wrong' } });
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), {
    target: { value: 'DELETE' },
  });
  await user.click(screen.getByRole('button', { name: 'Permanently delete account' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('current password is incorrect');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(accountProps.onSignedOutConfirmation).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'correct' } });
  await user.click(screen.getByRole('button', { name: 'Permanently delete account' }));
  expect(accountProps.onNotice).not.toHaveBeenCalled();
  expect(accountProps.onSignedOutConfirmation).toHaveBeenCalledExactlyOnceWith('Account deleted.');
  expect(vi.mocked(api.deleteAccount).mock.calls).toEqual([
    ['wrong', 'DELETE'],
    ['correct', 'DELETE'],
  ]);
  expect(keycloak.clearToken).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Current password')).toHaveValue('');
});

it('downloads the exported JSON and releases its temporary URL', async () => {
  const user = userEvent.setup();
  const createObjectURL = vi.fn().mockReturnValue('blob:tasks');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const data = {
    tags: [],
    version: 2 as const,
    workspaces: [],
    exported_at: '2026-10-31T12:00:00Z',
    tasks: [],
  };
  const request = deferred<typeof data>();
  vi.mocked(api.exportAccount).mockReturnValue(request.promise);
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Data' }));
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  await user.click(screen.getByRole('button', { name: 'Export' }));
  expect(screen.getByRole('button', { name: 'Exporting…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Permanently delete account' })).toBeDisabled();
  vi.useFakeTimers();
  await act(async () => request.resolve(data));
  expect(accountProps.onNotice).toHaveBeenLastCalledWith('Tasks exported.');
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(expect.any(Blob));
  const [blob] = createObjectURL.mock.calls[0];
  expect(blob.type).toBe('application/json');
  expect(JSON.parse(await blob.text())).toEqual(data);
  expect(click).toHaveBeenCalledOnce();
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.runOnlyPendingTimers();
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:tasks');
});

it('protects a password draft until it is cleared or explicitly discarded', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  const password = screen.getByRole('button', { name: 'Password' });
  const profileTab = screen.getByRole('button', { name: 'Profile' });
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  await user.click(password);
  const current = screen.getByLabelText('Current password');
  await user.type(current, 'current');
  expect(screen.getByText('Unsaved changes')).toBeVisible();
  expect(canUnload()).toBe(false);
  await user.clear(current);
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(canUnload()).toBe(true);

  await user.type(screen.getByLabelText('New password'), 'new-password-123');
  await user.click(profileTab);
  const dialog = within(screen.getByRole('dialog', { name: 'Unsaved changes' }));
  expect(dialog.getByRole('button', { name: 'Change password' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('New password')).toHaveValue('new-password-123');
  await user.type(current, 'current');
  await user.type(screen.getByLabelText('Confirm new password'), 'different-password');
  await user.click(profileTab);
  const mismatch = within(screen.getByRole('dialog'));
  expect(mismatch.getByRole('button', { name: 'Change password' })).toBeDisabled();
  await user.click(mismatch.getByRole('button', { name: 'Discard changes' }));
  expect(screen.getByRole('heading', { name: 'Profile' })).toBeVisible();
  expect(canUnload()).toBe(true);
  await user.click(password);
  for (const label of ['Current password', 'New password', 'Confirm new password']) {
    expect(screen.getByLabelText(label)).toHaveValue('');
  }
  expect(api.changePassword).not.toHaveBeenCalled();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('shows only the length error when two short passwords match', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Password' }));
  const next = screen.getByLabelText('New password');
  const confirmation = screen.getByLabelText('Confirm new password');
  const save = screen.getByRole('button', { name: 'Change password' });
  await user.type(screen.getByLabelText('Current password'), 'current-password');
  await user.type(next, 'a');
  await user.type(confirmation, 'a');
  await user.tab();
  expect(screen.getByRole('alert')).toHaveTextContent('Use at least 12 characters');
  expect(next).toBeInvalid();
  expect(confirmation).toBeValid();
  expect(save).toBeDisabled();

  await user.type(next, 'bcdefghijkl');
  expect(confirmation).toHaveProperty('validationMessage', "Your new passwords don't match.");
  expect(save).toBeDisabled();
  await user.type(confirmation, 'bcdefghijkl');
  expect(save).toBeEnabled();
});

it('keeps the session on rejected password changes and clears it after a successful change', async () => {
  const user = userEvent.setup();
  vi.mocked(api.changePassword)
    .mockRejectedValueOnce(new Error('Your current password is incorrect.'))
    .mockResolvedValueOnce(undefined);
  render(<AccountSettings {...accountProps} />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Password' }));
  const current = screen.getByLabelText('Current password');
  const next = screen.getByLabelText('New password');
  const confirmation = screen.getByLabelText('Confirm new password');
  expect(current).toHaveAttribute('type', 'password');
  expect(current).toHaveProperty('validationMessage', 'Enter your current password.');
  expect(next).toHaveProperty('validationMessage', 'Enter a new password.');
  expect(confirmation).toHaveProperty('validationMessage', 'Confirm your new password.');
  fireEvent.change(current, { target: { value: 'current-password' } });
  fireEvent.change(next, { target: { value: 'new-password-123' } });
  fireEvent.change(confirmation, { target: { value: 'different-password' } });
  const changePassword = screen.getByRole('button', { name: 'Change password' });
  expect(changePassword).toBeDisabled();
  fireEvent.blur(confirmation);
  expect(await screen.findByRole('alert')).toHaveTextContent("don't match");
  expect(confirmation).toHaveAccessibleDescription("Your new passwords don't match.");
  expect(api.changePassword).not.toHaveBeenCalled();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  fireEvent.change(confirmation, { target: { value: 'new-password-123' } });
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Change password' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('current password is incorrect');
  expect(current).toHaveValue('current-password');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(accountProps.onSignedOutConfirmation).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Change password' }));
  expect(accountProps.onNotice).not.toHaveBeenCalled();
  expect(current).toHaveValue('');
  expect(next).toHaveValue('');
  expect(confirmation).toHaveValue('');
  expect(keycloak.clearToken).toHaveBeenCalledOnce();
  expect(accountProps.onSignedOutConfirmation).toHaveBeenCalledExactlyOnceWith(
    'Password changed successfully. Sign in with your new password.',
  );
  expect(api.changePassword).toHaveBeenCalledTimes(2);
  expect(api.changePassword).toHaveBeenLastCalledWith('current-password', 'new-password-123');
});

it('shows load errors above the account heading without retry buttons and preserves edits', async () => {
  const user = userEvent.setup();
  vi.mocked(api.account)
    .mockRejectedValueOnce(new Error('Account unavailable'))
    .mockResolvedValueOnce(profile);
  vi.mocked(api.updateAccount).mockRejectedValue(new Error('Profile temporarily unavailable.'));
  const initial = render(<AccountSettings {...accountProps} />);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Account unavailable');
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.account).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('First name')).not.toBeInTheDocument();
  initial.unmount();
  render(<AccountSettings {...accountProps} />);
  await screen.findByLabelText('Email');
  await user.clear(screen.getByLabelText('First name'));
  await user.type(screen.getByLabelText('First name'), 'My draft');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Profile temporarily unavailable.');
  await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('First name')).toHaveValue('My draft');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Profile temporarily unavailable.');
});

it('shares pending actions and feedback across account sections', async () => {
  const user = userEvent.setup();
  const { promise, reject: fail } = deferred<never>();
  vi.mocked(api.savePreferences).mockReturnValueOnce(promise);
  render(<AccountSettings {...accountProps} />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const save = screen.getByRole('button', { name: 'Save preferences' });
  const priority = screen.getByLabelText('Default priority');
  const next = defaultPreferences.default_priority === 'high' ? 'low' : 'high';
  expect(save).toBeDisabled();
  await user.selectOptions(priority, next);
  expect(save).toBeEnabled();
  await user.selectOptions(priority, defaultPreferences.default_priority);
  expect(save).toBeDisabled();
  await user.selectOptions(priority, next);
  await user.click(save);
  expect(screen.getByRole('button', { name: 'Data' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Password' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await act(async () => fail(new Error('Preferences unavailable.')));
  expect(screen.getByRole('alert')).toHaveTextContent('Preferences unavailable.');
  await user.click(screen.getByRole('button', { name: 'Data' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
});

it('saves names without resubmitting an email that changed after profile loading', async () => {
  const user = userEvent.setup();
  const updated = { ...profile, first_name: 'Sam', email: 'confirmed@example.com' };
  vi.mocked(keycloak.updateToken).mockRejectedValueOnce(new TypeError('Offline'));
  const request = deferred<typeof profile>();
  vi.mocked(api.updateAccount).mockReturnValueOnce(request.promise);
  render(<AccountSettings {...accountProps} />);
  await screen.findByLabelText('Email');
  await user.clear(screen.getByLabelText('First name'));
  await user.type(screen.getByLabelText('First name'), 'Sam');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(api.updateAccount).toHaveBeenCalledExactlyOnceWith({
    first_name: 'Sam',
  });
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Update email' })).toBeDisabled();
  await act(async () => request.resolve(updated));
  expect(accountProps.onProfileSaved).toHaveBeenCalledWith(updated);
  expect(screen.getByLabelText('Email')).toHaveValue(updated.email);
  expect(accountProps.onNotice).toHaveBeenLastCalledWith('Profile updated.');
  expect(keycloak.updateToken).toHaveBeenCalledOnce();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('requests email confirmation and keeps the current profile until the link is confirmed', async () => {
  const user = userEvent.setup();
  const request = deferred<typeof profile>();
  vi.mocked(api.updateEmail).mockReturnValueOnce(request.promise);
  render(<AccountSettings {...accountProps} />);
  const email = await screen.findByLabelText('Email');
  await user.type(screen.getByLabelText('First name'), 'andra');
  expect(screen.getByRole('button', { name: 'Update email' })).toBeDisabled();
  await user.clear(email);
  expect(email).toHaveProperty('validationMessage', 'Enter your email address.');
  const update = screen.getByRole('button', { name: 'Update email' });
  expect(update).toBeDisabled();
  await user.type(email, 'sam');
  await user.tab();
  expect(update).toBeDisabled();
  expect(email).toHaveAccessibleDescription('Enter a valid email address, like alex@example.com.');
  expect(api.updateEmail).not.toHaveBeenCalled();
  expect(email).toHaveProperty(
    'validationMessage',
    'Enter a valid email address, like alex@example.com.',
  );
  await user.type(email, '@example.com');
  expect(email).toBeValid();
  expect(update).toBeDisabled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('Current password')).toHaveProperty(
    'validationMessage',
    'Enter your current password.',
  );
  fireEvent.change(screen.getByLabelText('Current password'), {
    target: { value: 'current-password' },
  });
  await user.click(screen.getByRole('button', { name: 'Update email' }));
  expect(api.updateEmail).toHaveBeenCalledWith('sam@example.com', 'current-password');
  expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await act(async () => request.resolve(profile));
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Email confirmation sent to sam@example.com. Confirm it, then refresh this page.',
  );
  expect(screen.getByRole('status')).toHaveClass('success-banner');
  expect(accountProps.onNotice).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Dismiss confirmation' }));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByLabelText('Email')).toHaveValue(profile.email);
  expect(screen.getByLabelText('First name')).toHaveValue('Alexandra');
  expect(screen.getByLabelText('Current password')).toHaveValue('');
  expect(accountProps.onProfileSaved).toHaveBeenCalledWith(profile);
});

it('merges a preference draft with changes from another tab and patches only local edits', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Default priority'), 'low');
  const theme = screen.getByLabelText('Appearance');
  await user.selectOptions(theme, 'system');
  await user.selectOptions(theme, defaultPreferences.theme);
  const latest = { ...defaultPreferences, theme: 'dark' as const };
  rerender(<AccountSettings {...accountProps} preferences={latest} />);
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark');
  vi.mocked(api.savePreferences).mockResolvedValue({ ...latest, default_priority: 'low' });
  await user.click(screen.getByRole('button', { name: 'Save preferences' }));
  expect(api.savePreferences).toHaveBeenCalledWith({ default_priority: 'low' });
});

it('enables profile changes independently of the email form and ignores reverted names', async () => {
  render(<AccountSettings {...accountProps} />);
  const name = await screen.findByLabelText('First name');
  const save = screen.getByRole('button', { name: 'Save changes' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'invalid' } });
  fireEvent.change(name, { target: { value: '' } });
  expect(save).toBeEnabled();
  fireEvent.change(name, { target: { value: ' Alex ' } });
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest('form')!);
  expect(api.updateAccount).not.toHaveBeenCalled();

  vi.mocked(api.updateAccount).mockResolvedValue({
    ...profile,
    first_name: 'Sam',
    last_name: 'Lee',
  });
  fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Lee' } });
  await userEvent.click(save);
  expect(api.updateAccount).toHaveBeenCalledExactlyOnceWith({ last_name: 'Lee' });
  expect(name).toHaveValue('Sam');
});

it('warns on unload only while preferences differ from saved values', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const theme = screen.getByLabelText('Appearance');
  expect(canUnload()).toBe(true);
  await user.selectOptions(theme, 'dark');
  expect(screen.getByText('Unsaved changes')).toBeVisible();
  expect(canUnload()).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(canUnload()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the preference draft on cancel or failed save and continues after retry', async () => {
  const user = userEvent.setup();
  vi.mocked(api.savePreferences)
    .mockRejectedValueOnce(new Error('Please try again.'))
    .mockResolvedValueOnce({ ...defaultPreferences, theme: 'dark' });
  render(<AccountSettings {...accountProps} />);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Appearance'), 'dark');
  const password = screen.getByRole('button', { name: 'Password' });
  await user.click(password);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark');
  expect(api.savePreferences).not.toHaveBeenCalled();
  await user.click(password);
  const dialog = within(screen.getByRole('dialog', { name: 'Unsaved changes' }));
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  expect(dialog.getByRole('alert')).toHaveTextContent('Please try again.');
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark');
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  expect(api.savePreferences).toHaveBeenLastCalledWith({ theme: 'dark' });
  expect(screen.getByRole('heading', { name: 'Password' })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it('discards a profile name and clears the email password when switching sections', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  await user.type(await screen.findByLabelText('First name'), 'andra');
  expect(screen.getByText('Unsaved changes')).toBeVisible();
  await user.type(screen.getByLabelText('Current password'), 'private');
  await user.click(screen.getByRole('button', { name: 'Data' }));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.getByLabelText('First name')).toHaveValue(profile.first_name);
  expect(screen.getByLabelText('Current password')).toHaveValue('');
  expect(api.updateAccount).not.toHaveBeenCalled();
});

it('loads the profile only when visited and recovers on a later visit after a failed load', async () => {
  const user = userEvent.setup();
  vi.mocked(api.account).mockRejectedValueOnce(new Error('Profile unavailable'));
  history.replaceState(null, '', '/account?section=reminders');
  try {
    render(<AccountSettings {...accountProps} />);
    expect(screen.getByLabelText('Email reminders')).toBeVisible();
    expect(api.account).not.toHaveBeenCalled();
    const profileTab = screen.getByRole('button', { name: 'Profile' });
    await user.click(profileTab);
    expect(await screen.findByRole('alert')).toHaveTextContent('Profile unavailable');
    await user.click(screen.getByRole('button', { name: 'Preferences' }));
    await user.click(profileTab);
    expect(await screen.findByLabelText('Email')).toHaveValue(profile.email);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Preferences' }));
    await user.click(profileTab);
    expect(api.account).toHaveBeenCalledTimes(2);
  } finally {
    history.replaceState(null, '', '/');
  }
});

it('warns only for a changed address and clears both email fields on discard', async () => {
  const user = userEvent.setup();
  render(<AccountSettings {...accountProps} />);
  const email = await screen.findByLabelText('Email');
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const leave = screen.getByRole('button', { name: 'Password' });
  fireEvent.change(email, { target: { value: 'new@example.com' } });
  expect(screen.getByText('Unsaved changes')).toBeVisible();
  expect(canUnload()).toBe(false);
  await user.click(leave);
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('button', { name: 'Update email' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(email).toHaveValue('new@example.com');
  fireEvent.change(email, { target: { value: 'ALEX@example.com' } });
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(canUnload()).toBe(true);

  fireEvent.change(email, { target: { value: 'invalid' } });
  await user.type(screen.getByLabelText('Current password'), 'secret');
  await user.click(leave);
  const invalid = within(screen.getByRole('dialog'));
  expect(invalid.getByRole('button', { name: 'Update email' })).toBeDisabled();
  await user.click(invalid.getByRole('button', { name: 'Discard changes' }));
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.getByLabelText('Email')).toHaveValue(profile.email);
  expect(screen.getByLabelText('Current password')).toHaveValue('');
  expect(api.updateEmail).not.toHaveBeenCalled();
  expect(canUnload()).toBe(true);
});

it('resolves name and email drafts separately and leaves only after confirmation is sent', async () => {
  const user = userEvent.setup();
  const updated = { ...profile, first_name: 'Sam' };
  vi.mocked(api.updateAccount).mockResolvedValueOnce(updated);
  vi.mocked(api.updateEmail)
    .mockRejectedValueOnce(new Error('Incorrect password.'))
    .mockResolvedValueOnce(updated);
  render(<AccountSettings {...accountProps} />);
  fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Sam' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  await user.type(screen.getByLabelText('Current password'), 'secret');
  expect(screen.getAllByText('Unsaved changes')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Password' }));
  const name = within(screen.getByRole('dialog'));
  await user.click(name.getByRole('button', { name: 'Save changes' }));
  expect(api.updateAccount).toHaveBeenCalledExactlyOnceWith({ first_name: 'Sam' });
  expect(api.updateEmail).not.toHaveBeenCalled();
  const email = within(screen.getByRole('dialog'));
  const send = email.getByRole('button', { name: 'Update email' });
  await user.click(send);
  expect(email.getByRole('alert')).toHaveTextContent('Incorrect password.');
  expect(screen.getByLabelText('Email')).toHaveValue('sam@example.com');
  await user.click(send);
  expect(api.updateEmail).toHaveBeenLastCalledWith('sam@example.com', 'secret');
  expect(screen.getByRole('heading', { name: 'Password' })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(accountProps.onNotice).toHaveBeenCalledWith(
    expect.stringContaining('Email confirmation sent to sam@example.com'),
  );
  await user.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(screen.getByLabelText('Email')).toHaveValue(profile.email);
});

it('loads current account usage on demand and retries failed requests', async () => {
  const user = userEvent.setup();
  vi.mocked(api.accountLimits)
    .mockRejectedValueOnce(new Error(requestError))
    .mockResolvedValue({
      workspaces: { used: 1, limit: 10 },
      tasks: { used: 6280, limit: 10000 },
      tags: { used: 0, limit: 100 },
      tokens: { used: 10, limit: 10 },
    });
  render(<AccountSettings {...accountProps} />);
  expect(api.accountLimits).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Account limits' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "We couldn't load your account limits.",
  );
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const region = screen.getByRole('region', { name: 'Account limits settings' });
  expect(await within(region).findAllByRole('meter')).toHaveLength(4);
  expect(screen.getByRole('meter', { name: 'Tasks' })).toHaveAttribute('aria-valuenow', '6280');
  expect(screen.getByRole('meter', { name: 'Tasks' })).toHaveAttribute('aria-valuemax', '10000');
  expect(screen.getByRole('meter', { name: 'Tags' })).toHaveAttribute('aria-valuenow', '0');
  expect(screen.getByRole('meter', { name: 'Personal access tokens' }).closest('li')).toHaveClass(
    'at-limit',
  );
  expect(within(region).queryByRole('link')).not.toBeInTheDocument();
});

async function openTokenEditor() {
  const user = userEvent.setup();
  keycloak.tokenParsed = { auth_time: Math.floor(Date.now() / 1000) - 301 };
  const calendar = {
    id: 'integration',
    name: 'Calendar',
    permission: 'write' as const,
    suffix: 'abcd',
    created_at: '2026-12-01T00:00:00Z',
    expires_at: null,
    last_used_at: null,
    last_used_ip: null,
    workspace_ids: [personal.id],
    ip_allowlist: ['192.0.2.1'],
  };
  vi.mocked(api.tokens).mockResolvedValue([calendar]);
  vi.mocked(api.editToken).mockResolvedValue({ ...calendar, permission: 'read' });
  vi.mocked(api.tokenUsage).mockResolvedValue({ limit: 1000, remaining: 1000, reset_at: null });
  render(<AccountSettings {...accountProps} workspaces={[personal, work]} />);
  await user.click(screen.getByRole('button', { name: 'Developer' }));
  await user.click(await screen.findByLabelText('Actions for Calendar'));
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  return { user, calendar, form: within(screen.getByRole('dialog')) };
}

it('requires verification only while a token edit expands access', async () => {
  const { user, calendar, form } = await openTokenEditor();
  const permission = form.getByLabelText('Permission');
  const verify = () => form.queryByRole('button', { name: 'Verify identity' });
  await user.selectOptions(permission, 'full');
  expect(verify()).toBeEnabled();
  await user.selectOptions(permission, 'read');
  expect(verify()).toBeNull();
  await user.click(form.getByLabelText('Work'));
  expect(verify()).toBeEnabled();
  await user.click(form.getByLabelText('Work'));
  expect(verify()).toBeNull();
  await user.click(form.getByRole('switch'));
  expect(verify()).toBeEnabled();
  await user.click(form.getByRole('switch'));
  expect(verify()).toBeNull();
  expect(api.editToken).not.toHaveBeenCalled();
  await user.click(form.getByRole('button', { name: 'Save changes' }));
  expect(api.editToken).toHaveBeenCalledWith(calendar.id, { permission: 'read' });
});

it('keeps a challenged IP edit until the user restores the narrower scope', async () => {
  const { user, calendar, form } = await openTokenEditor();
  vi.mocked(api.editToken).mockRejectedValueOnce(new ReauthenticationRequired());
  await user.selectOptions(form.getByLabelText('Permission'), 'read');
  const networks = form.getByLabelText('Allowed IP addresses and networks');
  fireEvent.change(networks, { target: { value: '192.0.2.0/24' } });
  await user.click(form.getByRole('button', { name: 'Save changes' }));
  expect(api.editToken).toHaveBeenCalledExactlyOnceWith(calendar.id, {
    permission: 'read',
    ip_allowlist: ['192.0.2.0/24'],
  });
  expect(form.getByRole('button', { name: 'Verify identity' })).toBeEnabled();
  expect(networks).toHaveValue('192.0.2.0/24');
  expect(accountProps.onNotice).not.toHaveBeenCalled();

  fireEvent.change(networks, { target: { value: calendar.ip_allowlist[0] } });
  expect(form.queryByRole('button', { name: 'Verify identity' })).not.toBeInTheDocument();
  await user.click(form.getByRole('button', { name: 'Save changes' }));
  expect(api.editToken).toHaveBeenCalledTimes(2);
  expect(api.editToken).toHaveBeenLastCalledWith(calendar.id, { permission: 'read' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(accountProps.onNotice).toHaveBeenCalledExactlyOnceWith('Token updated.');
});

it.each(['pending', 'unknown'] as const)(
  'signs out with a warning for %s deletion',
  async (status) => {
    const user = userEvent.setup();
    const reference = '8860d6d1-fb33-422a-b777-4fb5f2170bd3';
    vi.mocked(api.deleteAccount).mockResolvedValueOnce({ status, reference });
    render(<AccountSettings {...accountProps} />);
    await user.click(screen.getByRole('button', { name: 'Data' }));
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'private' } });
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), {
      target: { value: 'DELETE' },
    });
    await user.click(screen.getByRole('button', { name: 'Permanently delete account' }));
    expect(accountProps.onSignedOutConfirmation).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        status === 'pending' ? /in progress.*8860d6d1/ : /Do not resubmit.*8860d6d1/,
      ),
      'warning',
    );
    expect(keycloak.clearToken).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  },
);
