import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('sidebar order survives reload and can be reset', async ({ page, register }) => {
  await register('sidebar');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const views = page.getByRole('navigation', { name: 'Task views' }).getByRole('button');
  const handles = page.getByRole('button', { name: /^Reorder / });
  await page.goto('/account');
  await button('Preferences').click();
  await expect(handles.first()).toHaveAccessibleName('Reorder My tasks');
  await page.setViewportSize({ width: 320, height: 568 });
  const completed = button('Reorder Completed');
  const grip = (await completed.boundingBox())!;
  expect(Math.min(grip.width, grip.height)).toBeGreaterThanOrEqual(44);
  const row = page.getByRole('rowheader').filter({ has: completed });
  expect(await row.evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  const today = button('Reorder Today');
  await today.click();
  await expect(today).toBeFocused();
  const scroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowUp');
  await expect(handles.first()).toHaveAccessibleName('Reorder Today');
  await expect(today).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  await page.keyboard.press('ArrowDown');
  await expect(handles.first()).toHaveAccessibleName('Reorder My tasks');
  await today.dragTo(button('Reorder My tasks'));
  await expect(handles.first()).toHaveAccessibleName('Reorder Today');
  await expect(views.first()).toHaveAttribute('title', 'Today');
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(views.first()).toHaveAttribute('title', 'Today');
  await button('Preferences').click();
  await expect(handles.first()).toHaveAccessibleName('Reorder Today');
  await button('Reset to defaults').click();
  await expect(views.first()).toHaveAttribute('title', 'My tasks');
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
});

test('sidebar visibility and counts preview immediately and survive direct account loads', async ({
  page,
  register,
}) => {
  await register('sidebar-counts');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const nav = page.getByRole('navigation', { name: 'Task views' });
  const badges = nav.locator('.nav-count');
  const showToday = page.getByLabel('Show Today in sidebar');
  const countToday = page.getByLabel('Show task count for Today');
  await page.goto('/account');
  await button('Preferences').click();
  await expect(badges).toHaveCount(5);
  await page.getByLabel('Show task count for My tasks').uncheck();
  await expect(badges).toHaveCount(4);
  await showToday.uncheck();
  await expect(nav.getByTitle('Today', { exact: true })).toHaveCount(0);
  await expect(countToday).toBeDisabled();
  await showToday.check();
  await expect(button('Today 0')).toBeVisible();
  await countToday.uncheck();
  await expect(button('Today')).toBeVisible();
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(badges).toHaveCount(3);
  await button('Preferences').click();
  await countToday.check();
  await expect(badges).toHaveCount(4);
  await button('Profile').click();
  await button('Discard changes').click();
  await expect(badges).toHaveCount(3);
});
