import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('daily completion targets stay large and reachable across mobile date ranges', async ({
  page,
  register,
}) => {
  await register('day-targets');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/analytics');
  const range = page.getByLabel('Date range');
  const days = page.locator('.heat-column button');
  for (const [value, count] of [
    ['month', 30],
    ['quarter', 90],
  ] as const) {
    await range.selectOption(value);
    await expect(days).toHaveCount(count);
    const size = (await days.last().boundingBox())!;
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  }

  const calendar = page.locator('.heat-scroll');
  const atEnd = () => calendar.evaluate((el) => el.scrollWidth - el.scrollLeft - el.clientWidth);
  await expect.poll(atEnd).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(atEnd).toBeLessThanOrEqual(1);
  await days.last().focus();
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('ArrowLeft');
    const focused = page.locator('[data-day]:focus');
    const label = (await page.locator('.heat-labels').boundingBox())!;
    const cell = (await focused.boundingBox())!;
    expect(cell.x).toBeGreaterThanOrEqual(label.x + label.width - 1);
    await expect(focused).toBeInViewport({ ratio: 1 });
  }
  // Focus only reveals the selected weekday. Other rows can still be below the fold.
  await calendar.scrollIntoViewIfNeeded();
  await calendar.evaluate((el) => (el.scrollLeft = 0));
  await expect(days.first()).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(days.first()).toBeInViewport({ ratio: 1 });

  await range.selectOption('custom');
  await page.getByLabel('Start date', { exact: true }).fill('2020-01-01');
  await expect(calendar).toHaveAccessibleName(/^Daily completions from 2020-01-01/);
  const last = days.last();
  const size = (await last.boundingBox())!;
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  const end = await last.getAttribute('data-day');
  await last.press('Home');
  await expect(page.locator('[data-day="2020-01-01"]')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.locator(`[data-day="${end}"]`)).toBeFocused();
  await calendar.scrollIntoViewIfNeeded();
  await calendar.evaluate((element) => (element.scrollLeft = 0));
  await expect(days.first()).toHaveAttribute('data-day', '2020-01-01');
  await expect(days.first()).toBeInViewport({ ratio: 1 });
});

test('analytics separates manual creation, recurrence outcomes and projected workload', async ({
  page,
  register,
}) => {
  await register('report');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Walk');
  await select('Repeat').selectOption('day');
  await button('Add task').click();
  await page.getByRole('checkbox', { name: 'Mark Walk as completed' }).click();
  await expect(page.getByText('Tomorrow', { exact: true })).toBeVisible();
  await button('Walk').click();
  await button('Skip occurrence').click();
  await expect(page.getByText('Tomorrow', { exact: true })).toHaveCount(0);
  await button('New task').click();
  await page.getByLabel('Task name').fill('One-off');
  await button('Add task').click();
  await expect(button('One-off')).toBeVisible();
  await button('Analytics').click();
  const recurring = page.getByRole('region', { name: 'Recurring task performance' });
  const created = page.locator('.metric').filter({ hasText: 'Created' }).locator('strong');
  await expect(created).toHaveText('2');
  await expect(recurring.getByText('50%', { exact: true })).toBeVisible();
  await expect(page.getByText('Includes 4 projected repeats.')).toBeVisible();
  await select('Task type').selectOption('one_time');
  await expect(created).toHaveText('1');
  await expect(recurring).toHaveCount(0);
  await select('Task type').selectOption('recurring');
  await expect(recurring).toBeVisible();
  await expect(created).toHaveText('1');
  await select('Series').fill('walk');
  await page.getByRole('option', { name: 'Walk · active' }).click();
  await expect(recurring.getByText('Longest streak in period')).toBeVisible();
  await button('View series history').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Occurrence generated', { exact: true })).toHaveCount(2);
  await expect(dialog.getByText('Skipped', { exact: true })).toBeVisible();
  await button('Close').click();
  await page.setViewportSize({ width: 375, height: 760 });
  const info = (await button('About Created').boundingBox())!;
  expect(Math.min(info.width, info.height)).toBeGreaterThanOrEqual(44);
  for (const name of ['Created', 'Completed', 'High', 'Medium', 'Low']) {
    const toggle = page.locator('.chart-legend').getByRole('button', { name, exact: true });
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(recurring).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await button('Reset filters').click();
  await expect(created).toHaveText('2');
});

test('completion and series dialogs center their controls and page through a long series', async ({
  page,
  register,
}) => {
  await register('history-pages');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Morning stretch');
  await page.getByLabel('Repeat', { exact: true }).selectOption('day');
  await button('Add task').click();
  const complete = page.getByRole('checkbox', { name: 'Mark Morning stretch as completed' });
  for (let i = 0; i < 26; i++) await complete.click();
  await expect(button('Completed 26')).toBeVisible();
  await button('Analytics').click();

  async function checkPages(name: string, totalPages: number, lastRows: number) {
    const dialog = page.getByRole('dialog');
    const pages = dialog.getByRole('navigation', { name });
    const rows = dialog.locator('.field-control');
    await expect(rows).toHaveCount(25);
    await expect(pages).toContainText(`Page 1 of ${totalPages}`);
    await expect(pages).toHaveCSS(
      'background-color',
      await dialog.evaluate((element) => getComputedStyle(element).backgroundColor),
    );
    await expect(pages.getByRole('button', { name: 'Previous' })).toBeDisabled();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(pages.locator('.page-summary')).toHaveCSS('text-align', 'center');
      const offset = await pages.evaluate((nav) => {
        const first = nav.querySelector('button')!.getBoundingClientRect();
        const last = nav.querySelector('button:last-child')!.getBoundingClientRect();
        const modal = nav.closest('dialog')!.getBoundingClientRect();
        return Math.abs((first.left + last.right - modal.left - modal.right) / 2);
      });
      expect(offset).toBeLessThan(1);
    }
    await pages.getByRole('button', { name: 'Next' }).click();
    await expect(pages).toContainText(`Page 2 of ${totalPages}`);
    if (name === 'Daily completion pages') {
      const result = rows.first();
      await result.click();
      const editor = page.getByRole('dialog', { name: 'Edit task' });
      await editor.getByRole('button', { name: 'Close dialog' }).click();
      await expect(result).toBeFocused();
      await expect(pages).toContainText('Page 2 of 2');
    }
    if (totalPages > 2) await pages.getByRole('button', { name: 'Last page' }).click();
    await expect(rows).toHaveCount(lastRows);
    await expect(pages.getByRole('button', { name: 'Next' })).toBeDisabled();
    await pages.getByRole('button', { name: 'First page' }).click();
    await expect(rows).toHaveCount(25);
    await expect(pages).toContainText(`Page 1 of ${totalPages}`);
    await button('Close').click();
  }

  await page.getByRole('button', { name: /· 26 completed$/ }).click();
  await checkPages('Daily completion pages', 2, 1);
  await page.getByRole('combobox', { name: 'Series' }).fill('stretch');
  await page.getByRole('option', { name: 'Morning stretch · active' }).click();
  await button('View series history').click();
  // Creation plus a completion and generated occurrence for each day.
  await checkPages('Series history pages', 3, 3);
});
