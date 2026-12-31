import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('combine task filters, change selections and clear a custom date range on mobile', async ({
  page,
  register,
}) => {
  await page.setViewportSize({ width: 1520, height: 1158 });
  await register('filters');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  try {
    for (const [name, priority, repeat] of [
      ['Walk', 'medium', 'day'],
      ['Pay rent', 'high', 'month'],
      ['Buy coffee', 'low', ''],
    ]) {
      await button('New task').click();
      await page.getByLabel('Task name').fill(name);
      await select('Priority').selectOption(priority);
      if (repeat) await select('Repeat').selectOption(repeat);
      await button('Add task').click();
      await expect(button(name)).toBeVisible();
    }
    await button('Filters').click();
    const panel = page.getByRole('dialog', { name: 'Filters' });
    await panel.getByLabel('Medium').check();
    await panel.getByLabel('High').check();
    await select('Due date').selectOption('week');
    await select('Task type').selectOption('recurring');
    await expect(button('Show 2 tasks')).toBeEnabled();
    await expect(button('Filters')).toContainText('3');
    await expect(button('Filters')).toHaveAccessibleDescription('3 active filters');
    await select('Frequency').selectOption('day');
    await expect(button('Show 1 task')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(button('Filters')).toBeFocused();
    await expect(page.locator('.task-title')).toHaveText(['Walk']);
    await expect(page.locator('.filter-badges')).toHaveCount(0);
    await expect(button('Clear all')).toHaveCount(0);
    await button('Filters').click();
    await select('Frequency').selectOption('');
    await button('Show 2 tasks').click();
    await expect(page.locator('.task-title')).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 568 });
    await button('Filters').click();
    await select('Series status').focus();
    await page.keyboard.press('Tab');
    await expect(select('Frequency')).toBeFocused();
    await expect(select('Frequency')).toBeInViewport({ ratio: 1 });
    const footer = await button('Clear all').boundingBox();
    const frequency = await select('Frequency').boundingBox();
    expect(frequency!.y + frequency!.height).toBeLessThan(footer!.y);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 360, height: 720 });
    await button('Filters').click();
    await select('Due date').selectOption('custom');
    await panel.getByLabel('End date', { exact: true }).fill('2099-01-31');
    await panel.getByLabel('Start date', { exact: true }).fill('2099-01-01');
    await expect(button('Show 0 tasks')).toBeEnabled();
    await expect(panel).toBeInViewport();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole('button', { name: 'Clear all' }).click();
    await button('Show 3 tasks').click();
    await expect(button('Filters')).toHaveText('Filters');
    await expect(page.locator('.task-title')).toHaveCount(3);
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
  }
});
