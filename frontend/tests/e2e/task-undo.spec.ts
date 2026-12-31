import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('undo creation, edits and duplication while keeping deletion permanent', async ({
  page,
  register,
}) => {
  await register('undo');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const task = button('Buy tea');
  const empty = page.getByRole('heading', { name: 'Good things start with a small step.' });
  async function undoAction(message: string) {
    // Each new notice replaces the previous action's Undo button.
    const notice = page.getByRole('status').filter({ hasText: message });
    await notice.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(notice).toHaveCount(0);
  }

  async function create() {
    await button('New task').click();
    await page.getByLabel('Task name').fill('Buy tea');
    await button('Add task').click();
    await expect(task).toBeVisible();
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await create();
  await button('Filters').click();
  // A click that waits for the toast to expire would miss an overlapping Undo button.
  const show = button('Show 1 task');
  await expect(show).toBeEnabled();
  await expect(button('Undo')).toBeVisible();
  expect(
    await show.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
  await show.click();
  await undoAction('Task created.');
  await expect(empty).toBeVisible();
  await expect(task).toHaveCount(0);

  await page.setViewportSize({ width: 1280, height: 900 });
  await create();
  await task.click();
  await expect(button('Save changes')).toBeDisabled();
  await page.getByLabel('Task name').fill('Buy coffee');
  await expect(button('Save changes')).toBeEnabled();
  await button('Save changes').click();
  await expect(button('Buy coffee')).toBeVisible();
  await undoAction('Task updated.');
  await expect(task).toBeVisible();

  await button('Duplicate Buy tea').click();
  await expect(task).toHaveCount(2);
  await undoAction('Task duplicated.');
  await expect(task).toHaveCount(1);

  await button('Delete Buy tea').click();
  await button('Delete task').click();
  await expect(page.getByText('Task deleted.', { exact: true })).toBeVisible();
  await expect(button('Undo')).toHaveCount(0);
  await expect(empty).toBeVisible();
  await expect(task).toHaveCount(0);
});

test('quick priority changes can be cancelled or undone', async ({ page, register }) => {
  await register('priority');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const priority = page.getByRole('combobox', { name: 'Priority', exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Review catalog');
  await priority.selectOption('high');
  await button('Add task').click();

  const badge = button('Edit priority for Review catalog');
  await badge.click();
  await priority.selectOption('low');
  await button('Cancel').click();
  await expect(badge).toHaveAccessibleDescription('high');

  await page.setViewportSize({ width: 375, height: 700 });
  await badge.click();
  await expect(page.getByRole('dialog', { name: 'Edit priority' })).toBeInViewport({ ratio: 1 });
  await expect(priority).toHaveValue('high');
  await priority.selectOption('medium');
  await button('Save changes').click();
  await expect(badge).toHaveAccessibleDescription('medium');
  await page
    .getByRole('status')
    .filter({ hasText: 'Priority updated.' })
    .getByRole('button', {
      name: 'Undo',
    })
    .click();
  await expect(badge).toHaveAccessibleDescription('high');
});
