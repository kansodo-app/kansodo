import { expect, type Page } from '@playwright/test';
import { test } from './helpers/email';

async function checkSchedule(page: Page, ...expected: string[]) {
  const editor = page.getByRole('dialog');
  await expect(editor.getByText(/next dates ·/i)).toHaveCount(0);
  await editor.getByRole('button', { name: 'View schedule', exact: true }).click();
  const preview = page.locator('.schedule-preview');
  await preview.getByRole('button', { name: 'List' }).click();
  for (const text of expected) {
    await expect(preview.getByText(text, { exact: true })).toBeVisible();
  }
  await preview.getByRole('button', { name: 'Edit schedule' }).click();
}

test('a monthly series keeps its anchor across completion, skip and stop', async ({
  page,
  register,
}) => {
  await register('repeat');
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByLabel('Task name').fill('Review budget');
  await page.getByLabel('Due date', { exact: true }).fill('2099-01-31');
  await page.getByLabel('Repeat', { exact: true }).selectOption('month');
  await checkSchedule(page, 'Feb 28, 2099', 'Mar 31, 2099');
  await page.getByRole('button', { name: 'Add task' }).click();
  await page.getByRole('checkbox', { name: 'Mark Review budget as completed' }).click();
  await expect(page.getByText('Feb 28, 2099', { exact: true })).toBeVisible();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await expect(page.getByText('Jan 31, 2099', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Mark Review budget as completed' }).click();
  await expect(page.getByText('Feb 28, 2099', { exact: true })).toBeVisible();
  const edit = page.getByRole('button', { name: 'Review budget', exact: true });
  await edit.click();
  await page.getByRole('button', { name: 'Skip occurrence' }).click();
  await expect(page.getByText('Mar 31, 2099', { exact: true })).toBeVisible();
  await undo.click();
  await expect(page.getByText('Feb 28, 2099', { exact: true })).toBeVisible();
  await edit.click();
  await page.getByRole('button', { name: 'Skip occurrence' }).click();
  await expect(page.getByText('Mar 31, 2099', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 720 });
  await edit.click();
  await page.getByLabel('Repeat', { exact: true }).selectOption('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Every month')).toHaveCount(0);
  await undo.click();
  await expect(page.getByText('Every month')).toBeVisible();
});

test('custom completion interval ends after two occurrences', async ({ page, register }) => {
  await register('repeat');
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByLabel('Task name').fill('Check filters');
  await page.getByLabel('Repeat', { exact: true }).selectOption('custom');
  await page.getByLabel('Repeat every').fill('2');
  await page.getByRole('combobox', { name: 'Schedule' }).selectOption('completion');
  await page.getByRole('combobox', { name: 'Ends' }).selectOption('count');
  await page.getByLabel('Occurrences including this one').fill('2');
  await checkSchedule(page, 'Estimated dates', '2 occurrences left');
  await page.getByRole('button', { name: 'Add task' }).click();
  const checkbox = page.getByRole('checkbox', { name: 'Mark Check filters as completed' });
  await checkbox.click();
  await expect(page.getByText('Task completed.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Check filters', exact: true }).click();
  await checkSchedule(page, '1 occurrence left');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await checkbox.click();
  await expect(checkbox).toHaveCount(0);
});

test('advanced monthly schedules can be paused, resumed and edited', async ({ page, register }) => {
  await register('repeat');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Close books');
  await page.getByLabel('Due date', { exact: true }).fill('2099-01-01');
  await select('Repeat').selectOption('custom');
  await select('Unit').selectOption('month');
  await select('Repeat on').selectOption('ordinal');
  await select('Position').selectOption('-1');
  await select('Day').selectOption('weekday');
  await checkSchedule(page, 'Jan 30, 2099');
  await button('Add task').click();
  await button('Close books').click();
  await button('Pause series').click();
  await select('Resume').selectOption('date');
  await page.getByLabel('Resume date', { exact: true }).fill('2099-02-01');
  await button('Confirm pause').click();
  await expect(page.getByText('Resumes Feb 1, 2099')).toBeVisible();
  await page.reload();
  await button('Manage paused task Close books').click();
  await button('Resume now').click();
  await expect(page.getByRole('checkbox', { name: 'Mark Close books as completed' })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 720 });
  await button('Close books').click();
  await select('Repeat on').selectOption('dates');
  await button('15').click();
  await checkSchedule(page, 'Jan 15, 2099', 'Feb 1, 2099');
  await button('Save changes').click();
  await expect(page.getByText('Every month on 1, 15', { exact: true })).toBeVisible();
  await button('Close books').click();
  await button('Pause series').click();
  await button('Confirm pause').click();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await button('Close books').click();
  await button('Resume now').click();
  await page.getByRole('checkbox', { name: 'Mark Close books as completed' }).click();
  await expect(page.getByText('Jan 15, 2099', { exact: true })).toBeVisible();
});

test('working days and overdue defaults carry into new schedules with per-series overrides', async ({
  page,
  register,
}) => {
  await register('repeat');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  await page.goto('/account');
  await button('Preferences').click();
  await select('Default overdue behavior').selectOption('catch_up');
  await button('friday').click();
  await button('sunday').click();
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
  await page.goto('/');
  await button('New task').click();
  await page.getByLabel('Task name').fill('Morning run');
  await page.getByLabel('Due date', { exact: true }).fill('2099-01-01');
  await expect(select('Repeat').locator('option')).toHaveText([
    'Does not repeat',
    'Every day',
    'Every weekday',
    'Every week',
    'Every month',
    'Every year',
    'Custom…',
  ]);
  await select('Repeat').selectOption('custom');
  await page.setViewportSize({ width: 320, height: 740 });
  const weekdays = page.getByRole('group', { name: 'Repeat on' }).getByRole('button');
  await expect(weekdays).toHaveCount(7);
  const rows = await weekdays.evaluateAll((buttons) =>
    buttons.map((b) => b.getBoundingClientRect().top),
  );
  expect(new Set(rows).size).toBe(1);
  const fits = await select('Schedule').evaluate((field) => {
    const style = getComputedStyle(field);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = style.font;
    const width = context.measureText((field as HTMLSelectElement).selectedOptions[0].text).width;
    return (
      width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= field.clientWidth
    );
  });
  expect(fits).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '150%'));
  const wrapped = await weekdays.evaluateAll((buttons) =>
    buttons.map((b) => b.getBoundingClientRect().top),
  );
  expect(new Set(wrapped).size).toBe(2);
  expect(wrapped.filter((top) => top === wrapped[0])).toHaveLength(4);
  const schedule = select('Schedule');
  const display = schedule.locator('..').locator('.field-value');
  await expect(display).toHaveAttribute('data-value', 'Based on scheduled date');
  expect((await schedule.boundingBox())!.height).toBeGreaterThan(72);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const largeRows = await weekdays.evaluateAll((buttons) => {
    const counts = new Map<number, number>();
    for (const button of buttons) {
      const top = button.getBoundingClientRect().top;
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    return [...counts.values()];
  });
  expect(largeRows).toEqual([3, 2, 2]);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({ width: 1280, height: 900 });
  const shortcuts = ['Every working day', 'Every weekend'];
  const quickSchedules = page.getByRole('group', { name: 'Quick schedules' });
  await expect(quickSchedules.getByRole('button')).toHaveText(shortcuts);
  await button('Every working day').click();
  await expect(select('Overdue behavior')).toHaveValue('catch_up');
  await checkSchedule(page, 'Every working day · Mon, Tue, Wed, Thu, Sun');
  await button('Every weekend').click();
  await checkSchedule(page, 'Jan 3, 2099', 'Jan 4, 2099', 'Jan 10, 2099');
  await page.getByLabel('Repeat every').fill('2');
  await checkSchedule(page, 'Jan 3, 2099', 'Jan 4, 2099', 'Jan 17, 2099');
  await select('Unit').selectOption('year');
  await page.getByRole('combobox', { name: /Repeat in/ }).selectOption('months');
  await button('Feb').click();
  await checkSchedule(page, 'Feb 1, 2099', 'Jan 1, 2101');
  await select('Unit').selectOption('month');
  await select('Repeat on').selectOption('offset');
  await page.getByLabel('Days before month-end', { exact: true }).fill('2');
  await checkSchedule(page, 'Jan 29, 2099');
  await select('Repeat on').selectOption('ordinal');
  await select('Position').selectOption('-1');
  await select('Day').selectOption('workday');
  await checkSchedule(page, 'Jan 29, 2099', 'Mar 31, 2099');
  await select('Overdue behavior').selectOption('auto_skip');
  await button('Add task').click();
  await button('Morning run').click();
  await expect(select('Overdue behavior')).toHaveValue('auto_skip');
  await expect(select('Day')).toHaveValue('workday');
  await button('Cancel').click();

  for (const shortcut of shortcuts) {
    const name = `Run · ${shortcut}`;
    await button('New task').click();
    await page.getByLabel('Task name').fill(name);
    await select('Repeat').selectOption('custom');
    await button(shortcut).click();
    await button('Add task').click();
    await button(name).click();
    await expect(select('Repeat')).toHaveValue('custom');
    await expect(button(shortcut)).toHaveAttribute('aria-pressed', 'true');
    await expect(select('Apply changes to')).toBeVisible();
    await page.getByLabel('Task name').fill(`Updated ${name}`);
    await button('Save changes').click();
    await button(`Updated ${name}`).click();
    await expect(button(shortcut)).toHaveAttribute('aria-pressed', 'true');
    await button('Cancel').click();
  }
});

test('My tasks shows ending badges and previews the schedule without changing the draft', async ({
  page,
  register,
}) => {
  await register('repeat');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  try {
    await button('New task').click();
    await page.getByLabel('Task name').fill('Go for a run');
    await page.getByLabel('Due date', { exact: true }).fill('2099-12-30');
    await select('Repeat').selectOption('custom');
    for (const day of ['monday', 'wednesday', 'friday']) await button(day).click();
    await select('Ends').selectOption('count');
    await button('View schedule').click();
    const preview = page.getByRole('dialog', { name: 'Go for a run' });
    await expect(preview.locator('.schedule-months h4')).toHaveText([
      'December 2099',
      'January 2100',
    ]);
    await expect(preview.locator('time[data-state]')).toHaveCount(10);
    await expect(preview.locator('time[data-state=next]')).toHaveAttribute(
      'datetime',
      '2099-12-30',
    );
    await expect(preview.locator('time[data-state=final]')).toHaveAttribute(
      'datetime',
      '2100-01-20',
    );
    await button('List').click();
    await expect(preview.getByRole('listitem')).toHaveCount(10);
    await button('Edit schedule').click();
    await expect(page.getByLabel('Task name')).toHaveValue('Go for a run');
    await page.getByLabel('Occurrences including this one').fill('3');
    await button('Add task').click();
    await expect(page.getByText('3 left', { exact: true })).toBeVisible();
    await expect(page.locator('.ending-badge')).toHaveCSS('height', '20px');
    await page.getByRole('button', { name: /View schedule for Go for a run/ }).click();
    await expect(preview.locator('time[data-state]')).toHaveCount(3);
    await page.setViewportSize({ width: 375, height: 740 });
    await expect(preview.locator('.schedule-months h4')).toHaveCount(2);
    for (const name of ['List', 'Calendar']) {
      expect((await button(name).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await preview.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    await button('Edit schedule').click();
    await expect(button('Save changes')).toBeInViewport({ ratio: 1 });
    await page.getByLabel('Occurrences including this one').fill('1');
    await button('Save changes').click();
    await expect(page.getByText('Final occurrence', { exact: true })).toBeVisible();
    await expect(page.locator('.ending-badge')).toHaveCSS('height', '20px');
  } finally {
    await page.setViewportSize({ width: 1280, height: 850 });
  }
});
