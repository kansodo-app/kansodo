import { expect, type Response } from '@playwright/test';
import { test } from './helpers/email';

function tokenGrant(grant: string) {
  return (response: Response) =>
    response.url().endsWith('/protocol/openid-connect/token') &&
    new URLSearchParams(response.request().postData() ?? '').get('grant_type') === grant;
}

test('an open page refreshes its first access token without user activity', async ({
  page,
  register,
}) => {
  const email = await register('session-refresh');
  await expect(page.getByRole('button', { name: 'New task', exact: true })).toBeEnabled();
  await page.clock.install();
  const initial = page.waitForResponse(tokenGrant('authorization_code'));
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
  const address = page.getByLabel('Email', { exact: true });
  await expect(address).toHaveValue(email);
  const { expires_in } = await (await initial).json();
  expect(expires_in).toBeGreaterThan(0);
  const refreshed = page.waitForResponse(tokenGrant('refresh_token'), { timeout: 5000 });
  await page.clock.fastForward((expires_in + 1) * 1000);
  expect((await refreshed).ok()).toBe(true);
  await expect(address).toHaveValue(email);
});
