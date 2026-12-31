import { profile, task, renderLoadedApp, renderTaskList, mockSessionRevocation } from './fixtures';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../src/app/App';
import { connectionError, SessionExpiredError } from '../../../src/shared/errors';
import { api } from '../../../src/shared/api';
import { keycloak, register, signIn, signOut } from '../../../src/shared/auth';

it('removes the task undo action when the session ends', async () => {
  vi.mocked(api.update).mockResolvedValueOnce({ ...task, completed: true });
  await renderTaskList();
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: `Mark ${task.title} as completed` }));
  });
  expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
  act(() => keycloak.onAuthLogout?.());
  expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
});

it('closes the profile menu and shows a dismissible sign-out failure on the account page', async () => {
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.account).mockResolvedValue({ first_name: '', last_name: '', email: 'a@b.test' });
  vi.mocked(signOut).mockRejectedValueOnce(new Error(connectionError));
  const user = userEvent.setup();
  render(<App />);
  await screen.findByLabelText('Email');
  const menu = screen.getByLabelText(/^Your account(?:,|$)/).closest('details');
  await user.click(screen.getByLabelText(/^Your account(?:,|$)/));
  expect(menu).toHaveAttribute('open');
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  const banner = await screen.findByRole('alert');
  expect(banner).toHaveTextContent('We couldn’t sign you out.');
  expect(menu).not.toHaveAttribute('open');
  await user.click(within(banner).getByRole('button', { name: 'Dismiss error' }));
  expect(banner).not.toBeInTheDocument();
});

it('shows a dismissible welcome banner without a toast when preferences reveal an expired session', async () => {
  vi.mocked(api.preferences).mockImplementationOnce(async () => {
    keycloak.authenticated = false;
    keycloak.onAuthLogout?.();
    throw new SessionExpiredError();
  });
  render(<App />);
  const banner = await screen.findByRole('alert');
  expect(banner).toHaveTextContent('Your session has expired. Please sign in again.');
  expect(banner).toAppearBefore(screen.getByRole('button', { name: 'Sign in' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss error' }));
  expect(banner).not.toBeInTheDocument();
});

it('shows a dismissible startup preferences banner above the task heading without a toast', async () => {
  vi.mocked(api.preferences).mockRejectedValueOnce(new Error(connectionError));
  await renderTaskList();
  const banner = screen.getByRole('alert');
  expect(banner).toHaveTextContent(
    'We couldn’t load your preferences. We’re using the defaults for now.',
  );
  expect(banner).toAppearBefore(screen.getByRole('heading', { level: 1 }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss warning' }));
  expect(banner).not.toBeInTheDocument();
});

it('shows only the inline error in Preferences and keeps the defaults read-only', async () => {
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.preferences).mockRejectedValueOnce(new Error(connectionError));
  vi.mocked(api.account).mockResolvedValue({ first_name: '', last_name: '', email: 'a@b.test' });
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('using the defaults');
  fireEvent.click(screen.getByRole('button', { name: 'Preferences' }));
  expect(screen.getByRole('alert').textContent).toBe('We couldn’t load your preferences.');
  expect(screen.queryByLabelText('Default priority')).not.toBeInTheDocument();
});

it('keeps a failed preferences refresh in a banner independently of task toasts', async () => {
  vi.useFakeTimers();
  try {
    await renderLoadedApp();
    vi.mocked(api.preferences).mockRejectedValueOnce(new Error(connectionError));
    await act(async () => {
      fireEvent.focus(window);
    });
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent(
      'We couldn’t refresh your preferences. Your previous settings are still in use.',
    );
    expect(banner).toAppearBefore(screen.getByRole('heading', { level: 1 }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    vi.mocked(api.create).mockResolvedValueOnce({ ...task, id: 'copy' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: `Duplicate ${task.title}` }));
    });
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Task duplicated.');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(banner).toBeVisible();
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss warning' }));
    expect(banner).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('gives each account save a full five-second toast, even when the text repeats', async () => {
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.updateAccount).mockResolvedValue(profile);
  vi.useFakeTimers();
  try {
    await renderLoadedApp();
    const save = screen.getByRole('button', { name: 'Save changes' });
    for (let i = 0; i < 2; i++) {
      expect(save).toBeDisabled();
      fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Draft ' + i } });
      await act(async () => {
        fireEvent.click(save);
      });
      act(() => {
        vi.advanceTimersByTime(4999);
      });
      expect(screen.getByRole('status')).toHaveClass('toast');
      expect(screen.getByRole('status')).toHaveTextContent('Profile updated.');
    }
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('retries a password change from the leave dialog and signs out instead of navigating', async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.changePassword)
    .mockRejectedValueOnce(new Error('Please try again.'))
    .mockResolvedValueOnce(undefined);
  mockSessionRevocation();
  render(<App />);
  await user.click(await screen.findByRole('button', { name: 'Password' }));
  await user.type(screen.getByLabelText('Current password'), 'current-password');
  await user.type(screen.getByLabelText('New password'), 'updated-password');
  await user.type(screen.getByLabelText('Confirm new password'), 'updated-password');
  await user.click(screen.getByRole('button', { name: /^My tasks/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Unsaved changes' }));
  expect(dialog.getByText(/will sign you out/)).toBeVisible();
  const change = dialog.getByRole('button', { name: 'Change password' });
  await user.click(change);
  expect(dialog.getByRole('alert')).toHaveTextContent('Please try again.');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  await user.click(change);
  expect(api.changePassword).toHaveBeenCalledTimes(2);
  expect(api.changePassword).toHaveBeenLastCalledWith('current-password', 'updated-password');
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Password changed successfully.');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it('shows the sign-in screen and password-change confirmation after session revocation', async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.changePassword).mockResolvedValue(undefined);
  mockSessionRevocation();
  render(<App />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Password' }));
  fireEvent.change(screen.getByLabelText('Current password'), {
    target: { value: 'current-password' },
  });
  fireEvent.change(screen.getByLabelText('New password'), {
    target: { value: 'updated-password' },
  });
  fireEvent.change(screen.getByLabelText('Confirm new password'), {
    target: { value: 'updated-password' },
  });
  await user.click(screen.getByRole('button', { name: 'Change password' }));
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(
    'Password changed successfully. Sign in with your new password.',
  );
  expect(screen.queryByRole('heading', { name: 'Your account' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveClass('success-banner');
  await user.click(screen.getByRole('button', { name: 'Dismiss confirmation' }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('shows a dismissible confirmation instead of a toast after account deletion', async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/account');
  vi.mocked(api.account).mockResolvedValue({ first_name: '', last_name: '', email: 'a@b.test' });
  vi.mocked(api.deleteAccount).mockResolvedValue({ status: 'completed' });
  mockSessionRevocation();
  render(<App />);
  await screen.findByLabelText('Email');
  await user.click(screen.getByRole('button', { name: 'Data' }));
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  fireEvent.change(screen.getByLabelText('Current password'), {
    target: { value: 'current-password' },
  });
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), {
    target: { value: 'DELETE' },
  });
  await user.click(screen.getByRole('button', { name: 'Permanently delete account' }));
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
  const confirmation = screen.getByRole('status');
  expect(confirmation).toHaveClass('welcome-banner', 'success-banner');
  expect(confirmation).toHaveTextContent('Account deleted.');
  await user.click(within(confirmation).getByRole('button', { name: 'Dismiss confirmation' }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('provides sign-in and self-registration without fetching private data', async () => {
  const user = userEvent.setup();
  keycloak.authenticated = false;
  render(<App />);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.preferences).not.toHaveBeenCalled();
  expect(api.workspaces).not.toHaveBeenCalled();
  expect(api.account).not.toHaveBeenCalled();
  expect(api.tags).not.toHaveBeenCalled();
  expect(api.analytics).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Create your account' }));
  expect(register).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(signIn).toHaveBeenCalledOnce();
});
