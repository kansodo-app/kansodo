import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initializeAuth, keycloak } from '../../src/shared/auth';

vi.mock('keycloak-js', () => ({
  default: class {
    init = vi.fn();
    updateToken = vi.fn();
    clearToken = vi.fn();
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(keycloak.init).mockReset();
  history.replaceState(null, '', '/');
});
afterEach(() => vi.useRealTimers());

it('registers refresh before the first token and only clears a rejected session', async () => {
  delete keycloak.onTokenExpired;
  vi.mocked(keycloak.init).mockImplementationOnce(async () => {
    expect(keycloak.onTokenExpired).toBeTypeOf('function');
    return true;
  });
  await initializeAuth();
  vi.mocked(keycloak.updateToken)
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new Error('Invalid session'));
  const expire = () => keycloak.onTokenExpired!();
  await expire();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  await expire();
  expect(keycloak.clearToken).toHaveBeenCalledOnce();
});

it('bounds the wait for a stalled sign-in', async () => {
  vi.mocked(keycloak.init).mockReturnValueOnce(new Promise(() => {}));
  const failed = expect(initializeAuth()).rejects.toThrow('Sign-in timed out');
  await vi.advanceTimersByTimeAsync(14_999);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(vi.getTimerCount()).toBe(0);
});

it('clears the deadline when sign-in succeeds', async () => {
  vi.mocked(keycloak.init).mockResolvedValueOnce(true);
  await expect(initializeAuth()).resolves.toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves the sign-in error and cancels the deadline on rejection', async () => {
  const failure = new Error('Unable to verify sign-in');
  vi.mocked(keycloak.init).mockRejectedValueOnce(failure);
  await expect(initializeAuth()).rejects.toBe(failure);
  expect(vi.getTimerCount()).toBe(0);
});

const task = '/?task=8d6e006c-e647-4d76-b007-7419d33161b6';
const snooze = task + '&snooze=5062781c-f36b-4324-99b0-8b77c7aed041';

const complete = snooze.replace('snooze=', 'complete=');

it.each([
  [snooze, snooze],
  [complete, complete],
  [task + '&complete=invalid', '/'],
  [task + '&unrelated=value', task],
  ['/account?section=reminders', '/account?section=reminders'],
  [task + '&snooze=invalid', '/'],
])('restores only supported reminder parameters once across sign-in (%s)', async (link, path) => {
  history.replaceState(null, '', link);
  vi.mocked(keycloak.init).mockResolvedValueOnce(false).mockResolvedValue(true);
  await initializeAuth();
  expect(keycloak.init).toHaveBeenLastCalledWith(
    expect.objectContaining({ redirectUri: location.origin + '/' }),
  );
  history.replaceState(null, '', '/');
  await initializeAuth();
  expect(location.pathname + location.search).toBe(path);
  history.replaceState(null, '', '/');
  await initializeAuth();
  expect(location.pathname + location.search).toBe('/');
});
