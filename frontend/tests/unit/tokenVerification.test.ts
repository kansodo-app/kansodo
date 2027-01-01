import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keycloak } from '../../src/shared/auth';
import {
  clearTokenDraft,
  readTokenDraft,
  remainingVerificationMs,
  verifyTokenAction,
  type TokenDraft,
} from '../../src/features/account/tokenVerification';

vi.mock('../../src/shared/auth', () => ({ keycloak: { login: vi.fn() } }));

const draft: TokenDraft = {
  type: 'create',
  name: 'Morning report',
  permission: 'read',
  ids: ['personal'],
  limitIP: true,
  addresses: '192.0.2.0/24',
  period: 'never',
  custom: '',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  keycloak.subject = 'owner';
  delete keycloak.tokenParsed;
  keycloak.timeSkew = null;
  vi.mocked(keycloak.login).mockReset();
});

afterEach(() => {
  history.replaceState(null, '', '/');
});

it('uses authentication time with clock skew, even after a token refresh', () => {
  keycloak.timeSkew = 45;
  const now = Date.now() / 1000 - 45;
  keycloak.tokenParsed = { iat: now };
  expect(remainingVerificationMs()).toBe(0);
  keycloak.tokenParsed.auth_time = now + 1;
  expect(remainingVerificationMs()).toBe(0);
  keycloak.tokenParsed.auth_time = now - 299;
  expect(remainingVerificationMs()).toBe(1000);
  vi.advanceTimersByTime(1000);
  expect(remainingVerificationMs()).toBe(0);
});

it("restores only the same user's unexpired draft and distinguishes cancellation", async () => {
  await verifyTokenAction(draft);
  expect(keycloak.login).toHaveBeenCalledWith({
    prompt: 'login',
    maxAge: 0,
    redirectUri: location.origin + '/account#token-verification',
  });
  expect(readTokenDraft()).toEqual({ ...draft, returned: false });
  keycloak.subject = 'other';
  expect(readTokenDraft()).toBeUndefined();
  keycloak.subject = 'owner';
  history.replaceState(null, '', '/account#token-verification');
  expect(readTokenDraft()).toEqual({ ...draft, returned: true });
  clearTokenDraft();
  expect(location.hash).toBe('');
  expect(readTokenDraft()).toBeUndefined();
  await verifyTokenAction(draft);
  vi.advanceTimersByTime(899_999);
  expect(readTokenDraft()).toEqual({ ...draft, returned: false });
  vi.advanceTimersByTime(2);
  expect(readTokenDraft()).toBeUndefined();
});

it('rejects a corrupt or incomplete token draft even on the verification callback', async () => {
  await verifyTokenAction(draft);
  history.replaceState(null, '', '/account#token-verification');
  const key = 'kansodo.tokenDraft';
  const saved = JSON.parse(sessionStorage.getItem(key)!);
  for (const invalid of [
    { type: 'regenerate' },
    { permission: 'admin' },
    { ids: ['personal', null] },
    { period: 'invalid' },
  ]) {
    sessionStorage.setItem(key, JSON.stringify({ ...saved, draft: { ...draft, ...invalid } }));
    expect(readTokenDraft()).toBeUndefined();
  }
  sessionStorage.setItem(key, '{');
  expect(readTokenDraft()).toBeUndefined();
});

it('clears the draft when redirect fails and stays in the form when storage is blocked', async () => {
  vi.mocked(keycloak.login).mockRejectedValueOnce(new Error());
  await expect(verifyTokenAction(draft)).rejects.toThrow('start verification');
  expect(readTokenDraft()).toBeUndefined();
  vi.stubGlobal('sessionStorage', undefined);
  await expect(verifyTokenAction(draft)).rejects.toThrow('session storage');
  expect(keycloak.login).toHaveBeenCalledTimes(1);
});
