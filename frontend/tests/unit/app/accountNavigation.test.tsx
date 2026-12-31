import { profile, renderTaskList, openAccount } from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { api } from '../../../src/shared/api';
import { keycloak } from '../../../src/shared/auth';
import { deferred } from '../setup';

it('opens Manage account inside Kansodo and updates the displayed profile', async () => {
  const user = userEvent.setup();
  vi.mocked(api.updateAccount).mockResolvedValue({
    first_name: 'Sam',
    last_name: 'Green',
    email: 'alex@example.com',
  });
  await renderTaskList();
  await openAccount(user);
  expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(window.location.pathname).toBe('/account');
  const firstName = await screen.findByLabelText('First name');
  await user.clear(firstName);
  await user.type(firstName, 'Sam');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Profile updated.');
  expect(api.updateAccount).toHaveBeenCalledWith({ first_name: 'Sam' });
  expect(screen.getByText('Sam Green')).toBeInTheDocument();
  await user.click(screen.getByLabelText('Your account, Sam Green'));
  expect(screen.getByText('alex@example.com')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(window.location.pathname).toBe('/');
  expect(screen.getByText('Hello, Sam. Let’s make room for what matters.')).toBeInTheDocument();
});

it('clears optional profile names and falls back to a generic greeting', async () => {
  const user = userEvent.setup();
  const saved = { first_name: '', last_name: '', email: 'alex@example.com' };
  vi.mocked(api.updateAccount).mockResolvedValue(saved);
  await renderTaskList();
  await openAccount(user);
  const first = await screen.findByLabelText('First name');
  const last = screen.getByLabelText('Last name');
  expect(first).not.toBeRequired();
  expect(last).not.toBeRequired();
  await user.clear(first);
  await user.clear(last);
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Profile updated.');
  expect(api.updateAccount).toHaveBeenCalledWith({ first_name: '', last_name: '' });
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  expect(screen.getByText('Hello, there. Let’s make room for what matters.')).toBeInTheDocument();
});

it('uses a generic greeting when the token has no first name', async () => {
  const claims = keycloak.tokenParsed;
  keycloak.tokenParsed = { preferred_username: 'test@example.com', email: 'test@example.com' };
  try {
    await renderTaskList();
    expect(screen.getByText('Hello, there. Let’s make room for what matters.')).toBeInTheDocument();
    expect(
      screen.queryByText('Hello, test. Let’s make room for what matters.'),
    ).not.toBeInTheDocument();
  } finally {
    keycloak.tokenParsed = claims;
  }
});

it('opens a direct account URL within the dashboard and supports browser navigation', async () => {
  window.history.replaceState(null, '', '/account');
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
  await screen.findByLabelText('Email');
  expect(screen.getByRole('navigation', { name: 'Task views' })).toBeInTheDocument();
  window.history.replaceState(null, '', '/');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(
    await screen.findByRole('heading', { name: 'Your tasks. Your pace.' }),
  ).toBeInTheDocument();
});

it('waits for a profile save before navigating to the chosen task view', async () => {
  const user = userEvent.setup();
  const request = deferred<typeof profile>();
  vi.mocked(api.updateAccount).mockReturnValueOnce(request.promise);
  await renderTaskList();
  await openAccount(user);
  await user.type(await screen.findByLabelText('First name'), 'andra');
  await user.click(screen.getByRole('button', { name: /^Upcoming/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Unsaved changes' }));
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  expect(window.location.pathname).toBe('/account');
  expect(dialog.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
  await act(async () => request.resolve({ ...profile, first_name: 'Alexandra' }));
  expect(window.location.pathname).toBe('/');
  expect(screen.getByRole('button', { name: /^Upcoming/ })).toHaveAttribute('aria-current', 'page');
  expect(api.updateAccount).toHaveBeenCalledExactlyOnceWith({ first_name: 'Alexandra' });
});

it('restores account history on Back and follows the original entry on discard', async () => {
  const user = userEvent.setup();
  await renderTaskList();
  await openAccount(user);
  await user.click(screen.getByRole('button', { name: 'Preferences' }));
  await user.selectOptions(screen.getByLabelText('Appearance'), 'dark');
  window.history.back();
  await screen.findByRole('dialog', { name: 'Unsaved changes' });
  await waitFor(() => expect(window.location.pathname).toBe('/account'));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('Appearance')).toHaveValue('dark');
  window.history.back();
  await screen.findByRole('dialog', { name: 'Unsaved changes' });
  await waitFor(() => expect(window.location.pathname).toBe('/account'));
  await user.click(screen.getByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  expect(api.savePreferences).not.toHaveBeenCalled();
  window.history.forward();
  expect(await screen.findByLabelText('First name')).toBeVisible();
});
