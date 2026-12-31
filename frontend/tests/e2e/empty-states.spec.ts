import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('empty tag, activity and usage messages have matching dividers', async ({
  page,
  register,
}) => {
  await register('dividers');
  await page.goto('/account');
  const select = (name: string) => page.getByRole('button', { name, exact: true }).click();
  async function checkDivider(message: string) {
    const row = page.getByText(message, { exact: true });
    await expect(row).toBeVisible();
    await expect(row).toHaveCSS('border-top-width', '1px');
    await expect(row).toHaveCSS('border-top-style', 'solid');
    await expect(row).toHaveCSS('padding-top', '12px');
  }
  await select('Tags');
  await checkDivider('No tags yet.');
  await select('Developer');
  await select('Activity');
  await checkDivider('No requests yet.');
  await select('Usage');
  await checkDivider('No requests in this period.');
});
