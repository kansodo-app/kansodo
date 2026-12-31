import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('account limits reflect a new account on desktop and mobile', async ({ page, register }) => {
  await register('limits');
  await page.goto('/account');
  await page.getByRole('button', { name: 'Account limits' }).click();
  const workspaces = page.getByRole('meter', { name: 'Workspaces' });
  await expect(workspaces).toHaveAttribute('aria-valuetext', '1 of 10');
  for (const name of ['Tasks', 'Tags', 'Personal access tokens']) {
    await expect(page.getByRole('meter', { name })).toHaveAttribute('aria-valuenow', '0');
  }

  for (const width of [1440, 1110, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('meter', { name: 'Personal access tokens' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    const track = await workspaces.boundingBox();
    const fill = await workspaces.locator('div').boundingBox();
    expect(fill!.width / track!.width).toBeCloseTo(0.1, 2);
  }
});

test('Developer shows API usage, reset time and the exhausted quota', async ({
  page,
  register,
}) => {
  await register('api-usage');
  await page.goto('/account');
  let remaining = 358;
  await page.route('**/api/account/tokens/usage', (route) =>
    route.fulfill({ json: { limit: 1000, remaining, reset_at: 1800000000 } }),
  );
  const usage = page.getByRole('meter', { name: 'API usage' });
  for (remaining of [358, 0]) {
    await page.getByRole('button', { name: 'Developer', exact: true }).click();
    await expect(usage).toHaveAttribute('aria-valuenow', String(1000 - remaining));
    await expect(page.getByText(`${remaining} remaining across all tokens`)).toBeVisible();
    await expect(page.getByText(/^Resets at /)).toBeVisible();
    await expect(page.locator('.token-usage.at-limit')).toHaveCount(remaining === 0 ? 1 : 0);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(usage).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
    await page.getByRole('button', { name: 'Account limits' }).click();
  }
});
