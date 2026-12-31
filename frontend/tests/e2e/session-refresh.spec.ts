import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('an open page refreshes its first access token without user activity', async ({
  page,
  register,
}) => {
  await register('session-refresh');
  await page.waitForLoadState('networkidle');
  await page.clock.install();
  const tokenUrl = /\/protocol\/openid-connect\/token$/;
  const initial = page.waitForResponse(tokenUrl);
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
  const { expires_in } = await (await initial).json();
  await page.waitForLoadState('networkidle');
  const refreshed = page.waitForResponse(tokenUrl, { timeout: 5000 });
  await page.clock.fastForward((expires_in + 1) * 1000);
  expect((await refreshed).ok()).toBe(true);
});
