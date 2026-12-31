import { expect } from '@playwright/test';
import { readEmail, test } from './helpers/email';

// The deadline below is entered using ISO UTC date and time fields.
test.use({ timezoneId: 'UTC' });

test('email reminders respect privacy and require confirmation to snooze or complete', async ({
  page,
  register,
}) => {
  const address = await register('reminder');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('New task')).toBeVisible();
  await page.goto('/account?section=reminders');
  const delivery = page.getByRole('combobox', { name: 'Email reminders' });
  await expect(delivery).toHaveValue('enable');
  const defaults = page.getByLabel('Tasks with a due time');
  await expect(defaults.getByRole('option', { name: /^[24] hours before$/ })).toHaveCount(0);
  await defaults.selectOption({ label: '1 week before' });
  await defaults.selectOption('15');
  const description = page.getByRole('combobox', { name: 'Description' });
  await expect(description).toHaveValue('hide');
  await description.selectOption({ label: 'Show' });
  await button('Save changes').click();
  await expect(page.getByText('Reminders saved.')).toBeVisible();
  await page.goto('/');
  await button('New task').click();
  const deadline = new Date(Date.now() + 16 * 60000 + 10000).toISOString();
  await page.getByLabel('Task name').fill('Submit expense report');
  await page.getByLabel('Description').fill('Attach the train receipt.');
  await page.getByLabel('Due date', { exact: true }).fill(deadline.slice(0, 10));
  await page.getByLabel('Due time', { exact: true }).fill(deadline.slice(11, 16));
  await expect(page.getByRole('combobox', { name: 'Email reminder' })).toHaveValue('15');
  await button('Add task').click();
  await expect(page.locator('.reminder-badge')).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const badge = await page.locator('.reminder-badge').boundingBox();
    const due = await page.locator('.due-date').boundingBox();
    expect(badge!.y + badge!.height).toBeLessThan(due!.y);
  }
  await page.goto('about:blank');
  const { Text: text } = await readEmail(page, address, /Submit expense report/, {
    timeout: 100_000,
    intervals: [2000],
  });
  expect(text).toContain('Attach the train receipt.');
  expect(text).toContain('Medium priority');
  const link = (label: string) =>
    text
      .split(label + ':')[1]
      .trimStart()
      .split(/\s/)[0];
  await page.goto(link('Open task'));
  await expect(page.getByRole('heading', { name: 'Edit task' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button('Close dialog')).toBeFocused();
  await expect(page.getByLabel('Task name')).toHaveValue('Submit expense report');
  const reminder = page.getByRole('combobox', { name: 'Email reminder', exact: true });
  await expect(reminder).toHaveValue('15');
  await expect(reminder).not.toHaveAttribute('aria-invalid', 'true');
  await button('Cancel').click();
  await page.goto(link('Snooze'));
  await expect(page.getByRole('heading', { name: 'Snooze reminder' })).toBeFocused();
  await button('30 min').click();
  await button('Snooze 30 min').click();
  await expect(page.getByText('Reminder snoozed for 30 minutes.')).toBeVisible();
  await expect(page.locator('.reminder-badge')).toContainText('Snoozed to');
  await page.reload();
  await expect(page.locator('.reminder-badge')).toContainText('Snoozed to');
  await page.goto(link('Snooze'));
  await expect(page.getByRole('dialog', { name: 'Reminder already snoozed' })).toBeVisible();
  await button('Open task').click();
  await expect(page.getByLabel('Task name')).toHaveValue('Submit expense report');
  await button('Cancel').click();
  const positions = () =>
    page.locator('.priority-badge, .due-date').evaluateAll((items) =>
      items.map((item) => {
        const { x, y } = item.getBoundingClientRect();
        return [x, y];
      }),
    );
  const beforeClear = await positions();
  await expect(button('Clear email reminder for Submit expense report')).toHaveAttribute(
    'title',
    'Clear email reminder',
  );
  await button('Clear email reminder for Submit expense report').click();
  await expect(page.locator('.reminder-badge')).toHaveCount(0);
  await expect(button('Clear email reminder for Submit expense report')).toHaveCount(0);
  expect(await positions()).toEqual(beforeClear);
  await button('Undo').click();
  await expect(page.locator('.reminder-badge')).toContainText('Snoozed to');
  await page.goto(link('Complete task'));
  const modal = page.getByRole('dialog', { name: 'Complete task' });
  await expect(modal).toBeVisible();
  await expect(modal).not.toContainText('Submit expense report');
  await button('Complete task').click();
  await expect(page.getByText('Task completed.', { exact: true })).toBeVisible();
  await expect(page.locator('.reminder-badge')).toHaveCount(0);
  await button('Undo').click();
  await expect(page.locator('.reminder-badge')).toContainText('Snoozed to');
  await page.goto(link('Manage email reminders'));
  await expect(description).toHaveValue('show');
  await delivery.selectOption('disable');
  await button('Save changes').click();
  await expect(page.getByText('Reminders saved.')).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('img', { name: 'Email reminders disabled' })).toBeVisible();
});
