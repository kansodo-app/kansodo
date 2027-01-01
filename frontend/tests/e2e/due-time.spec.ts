import { expect } from '@playwright/test';
import { test } from './helpers/email';

test.use({ timezoneId: 'America/Los_Angeles' });

test('due times persist across formats, edits and duplication', async ({ page, register }) => {
  await register('clock');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const date = page.getByLabel('Due date', { exact: true });
  const time = page.getByLabel('Due time', { exact: true });
  const priority = page.getByLabel('Priority', { exact: true });
  const deadline = page.locator('.due-date time');
  async function checkDateSpacing() {
    await expect(page.locator('.due-date svg')).toBeVisible();
    const [before, after] = await page.locator('.task-row').evaluate((row) => {
      const badge = row.querySelector('.priority-badge')!.getBoundingClientRect();
      const calendar = row.querySelector('.due-date svg')!.getBoundingClientRect();
      const action = row.querySelector('.task-actions svg')!.getBoundingClientRect();
      const label = document.createRange();
      label.selectNodeContents(row.querySelector('.due-date')!.lastChild!);
      return [calendar.left - badge.right, action.left - label.getBoundingClientRect().right];
    });
    expect(before).toBeGreaterThan(0);
    expect(Math.abs(before - after)).toBeLessThan(1);
  }
  async function checkDeadlineLayout() {
    for (const width of [1600, 1280, 1024, 375, 320]) {
      await page.setViewportSize({ width, height: 980 });
      if (width >= 1024) await checkDateSpacing();
      if (width === 1024) {
        const row = page.locator('.task-row');
        const text = await row.locator('.task-text').boundingBox();
        expect(text!.width).toBeGreaterThan((await row.boundingBox())!.width / 2);
      }
      const lines = await deadline.evaluate((time) => {
        const label = time.parentElement!;
        return label.offsetHeight / parseFloat(getComputedStyle(label).lineHeight);
      });
      expect(lines, `Date and time at ${width}px`).toBeCloseTo(1, 1);
    }
    await page.setViewportSize({ width: 1280, height: 980 });
  }
  await page.setViewportSize({ width: 390, height: 840 });
  await button('New task').click();
  for (const name of ['Cancel', 'Add task']) {
    await expect(button(name)).toBeInViewport({ ratio: 1 });
  }
  await button('Choose due date').click();
  await expect(button('Add task')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(time).toHaveValue('');
  await page.getByLabel('Task name').fill('Call the electrician');
  await page.getByLabel('Description').fill('Confirm the quote for the home office lighting.');
  await time.fill('26:66');
  await date.fill('Feb 31, 2027');
  await date.blur();
  const errors = page.locator('.due-fields [role="alert"]');
  await expect(errors).toHaveCount(2);
  const [dateError, timeError] = await errors.evaluateAll((messages) =>
    messages.map((message) => message.getBoundingClientRect()),
  );
  expect(dateError.right).toBeLessThanOrEqual(timeError.left);
  await date.clear();
  await time.fill('15:15');
  await expect(button('Add task')).toBeDisabled();
  const missingDate = 'Choose a due date for this time.';
  await expect(page.getByRole('alert')).toHaveText(missingDate);
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await expect(date).toHaveAccessibleDescription(missingDate);
  await time.clear();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(button('Add task')).toBeEnabled();
  await time.fill('15:15');
  await expect(page.getByRole('alert')).toHaveText(missingDate);
  await date.fill('2099-05-28');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(date).not.toHaveAttribute('aria-invalid');
  await date.blur();
  // Focusing a late date should leave the month controls visible on short screens.
  await page.setViewportSize({ width: 320, height: 568 });
  await button('Choose due date').click();
  await expect(button('Previous month')).toBeInViewport({ ratio: 1 });
  await expect(button('Next month')).toBeInViewport({ ratio: 1 });
  const dayButton = page.locator('.date-calendar button:focus');
  await expect(dayButton).toBeInViewport({ ratio: 1 });
  expect((await dayButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await button('Next month').boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Escape');
  await date.fill('2099-09-30');
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  await button('Choose due date').click();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowUp');
    const heading = (await page.locator('.calendar-heading').boundingBox())!;
    const focused = (await dayButton.boundingBox())!;
    expect(focused.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    await expect(dayButton).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 568, height: 320 });
  for (const name of ['Add task', 'Cancel']) {
    await expect(button(name)).toBeInViewport({ ratio: 1 });
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await date.fill('2099-05-28');
  await date.blur();
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 950 });
    const [day, clock, level] = await Promise.all([
      date.boundingBox(),
      time.boundingBox(),
      priority.boundingBox(),
    ]);
    expect(await date.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const field of [date, time]) await expect(field).toHaveCSS('font-size', '16px');
    for (const name of ['Choose due date', 'Choose due time']) {
      expect((await button(name).boundingBox())!.width).toBeGreaterThanOrEqual(44);
    }
    if (width === 320) {
      expect(day!.x).toBe(clock!.x);
      expect(day!.y + day!.height).toBeLessThan(clock!.y);
    } else {
      expect(day!.y).toBe(clock!.y);
      expect(day!.x + day!.width).toBeLessThan(clock!.x);
    }
    expect(level!.y).toBeGreaterThan(clock!.y + clock!.height);
    await button('Choose due time').click();
    const picker = page.getByRole('group', { name: 'Choose time' });
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(button('Add task')).toBeInViewport({ ratio: 1 });
    const box = (await picker.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  }
  // At 320px, enlarging the text must leave the full date and time visible.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  try {
    for (const field of [date, time]) {
      expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  } finally {
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  }
  await button('Choose due time').click();
  await page.getByRole('button', { name: /Next minute/ }).click();
  await button('Done').click();
  await expect(time).toHaveValue('15:30');
  await button('Add task').click();
  await expect(deadline).toHaveText('15:30');
  await checkDeadlineLayout();
  await page.goto('/account');
  await button('Preferences').click();
  await expect(page.getByLabel('Timezone', { exact: true })).toHaveValue('America/Los Angeles');
  const format = page.getByLabel('Time format');
  await expect(format).toHaveValue('24h');
  await format.selectOption('12h');
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
  await page.goto('/');
  await expect(deadline).toHaveText('3:30 PM');
  await checkDeadlineLayout();
  await button('Duplicate Call the electrician').click();
  await expect(deadline).toHaveText(['3:30 PM', '3:30 PM']);
  await button('Undo').click();
  await expect(deadline).toHaveCount(1);
  await button('Call the electrician').click();
  await expect(button('Save changes')).toBeDisabled();
  await expect(time).toHaveValue('3:30 PM');
  await button('Choose due time').click();
  await button('Clear time').click();
  await expect(button('Save changes')).toBeEnabled();
  await button('Save changes').click();
  await expect(deadline).toHaveCount(0);
  await checkDateSpacing();
  await button('Undo').click();
  await expect(deadline).toHaveText('3:30 PM');
});

test('quick deadline edits reschedule the reminder and Undo restores both', async ({
  page,
  register,
}) => {
  await register('deadline');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Send invoice');
  await page.getByLabel('Due date', { exact: true }).fill('2099-01-12');
  await page.getByLabel('Due time', { exact: true }).fill('14:00');
  await page.getByLabel('Email reminder', { exact: true }).selectOption('30');
  await button('Add task').click();

  const date = button('Edit due date for Send invoice');
  const reminder = button('Edit reminder for Send invoice');
  await date.click();
  const editor = page.getByRole('dialog', { name: 'Edit due date' });
  await expect(button('Save changes')).toBeDisabled();
  await button('Choose due date').click();
  await button('Next month').click();
  await expect(editor.getByRole('grid', { name: 'February 2099' })).toBeVisible();
  await button('Clear date').click();
  await expect(editor.getByLabel('Due date', { exact: true })).toHaveValue('');
  await button('Cancel').click();
  await date.click();
  await button('Choose due date').click();
  await button('Jan 14, 2099').click();
  await editor.getByLabel('Due time', { exact: true }).fill('15:30');
  await expect(editor.getByText(/Email will be sent/)).toHaveCount(0);
  await button('Save changes').click();
  await expect(date).toContainText('Jan 14, 2099 15:30');
  await expect(reminder).toContainText('15:00');
  await button('Undo').click();
  await expect(date).toContainText('Jan 12, 2099 14:00');
  await expect(reminder).toContainText('13:30');
});

test('a stale deadline edit cannot clear a reminder saved in another tab', async ({
  page,
  register,
}) => {
  await register('deadline-conflict');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const date = page.getByLabel('Due date', { exact: true });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Travel');
  await date.fill('2099-01-12');
  await button('Add task').click();
  await button('Edit due date for Travel').click();
  await date.clear();

  const other = await page.context().newPage();
  await other.goto('/');
  await other.getByRole('button', { name: 'Travel', exact: true }).click();
  await other.getByLabel('Email reminder', { exact: true }).selectOption('1');
  await other.getByRole('button', { name: 'Save changes' }).click();
  await expect(other.getByRole('button', { name: 'Edit reminder for Travel' })).toBeVisible();
  await other.close();

  await button('Save changes').click();
  await expect(page.getByRole('alert')).toContainText('This task has changed');
  await expect(date).toHaveValue('');
  await page.reload();
  await expect(button('Edit due date for Travel')).toContainText('Jan 12, 2099');
  await expect(button('Edit reminder for Travel')).toContainText('Jan 11, 2099 09:00');
});

test('tasks with and without a reminder keep their columns aligned', async ({ page, register }) => {
  await register('alignment');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  for (const title of ['Call', 'Email']) {
    await button('New task').click();
    await page.getByLabel('Task name').fill(title);
    await page.getByLabel('Due date', { exact: true }).fill('2099-01-12');
    if (title === 'Call') {
      await page.getByLabel('Email reminder', { exact: true }).selectOption('1');
    }
    await button('Add task').click();
    await expect(button('Edit ' + title)).toBeVisible();
  }
  const columns = () =>
    page
      .locator('.task-row')
      .evaluateAll((rows) =>
        rows.map((row) =>
          ['.priority-badge', '.due-date', '[title="Edit task"]'].map(
            (selector) => row.querySelector(selector)!.getBoundingClientRect().left,
          ),
        ),
      );
  await expect(button('Clear email reminder for Email')).toHaveCount(0);
  const reminder = button('Edit reminder for Call');
  await expect(reminder).toContainText('Jan 11, 2099 09:00');
  const lines = await reminder
    .locator('.reminder-badge')
    .evaluate((badge) => badge.clientHeight / parseFloat(getComputedStyle(badge).lineHeight));
  expect(lines).toBeCloseTo(1, 1);
  const before = await columns();
  expect(before[0]).toEqual(before[1]);
  await button('Clear email reminder for Call').click();
  await expect(button('Clear email reminder for Call')).toHaveCount(0);
  expect(await columns()).toEqual(before);

  await page.setViewportSize({ width: 1024, height: 900 });
  const rightInset = await page
    .locator('.task-row')
    .first()
    .evaluate((row) => {
      const actions = row.querySelector('.task-actions')!.getBoundingClientRect();
      return (
        row.getBoundingClientRect().right -
        actions.right -
        parseFloat(getComputedStyle(row).paddingRight)
      );
    });
  expect(Math.abs(rightInset)).toBeLessThan(1);
});

test('a skipped local time and a full Unicode title survive saving and editing', async ({
  page,
  register,
}) => {
  await register('clock-change');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const title = '📝'.repeat(200);
  const name = page.getByLabel('Task name', { exact: true });
  const time = page.getByLabel('Due time', { exact: true });
  await button('New task').click();
  await name.fill(title + 'x');
  await expect(name).toHaveValue(title);
  await page.getByLabel('Due date', { exact: true }).fill('2099-03-08');
  await time.fill('02:30');
  await page.getByLabel('Email reminder', { exact: true }).selectOption('0');
  await expect(page.getByText(/clock skips 02:30/)).toBeVisible();
  await button('Add task').click();
  await expect(page.locator('.due-date time')).toHaveText('03:00');
  await expect(page.locator('.reminder-badge')).toHaveText(/03:00/);
  await button(title).click();
  await expect(time).toHaveValue('02:30');
  await expect(name).toHaveValue(title);
  await name.fill('A' + title.slice(2));
  await button('Save changes').click();
  await expect(button('A' + title.slice(2))).toBeVisible();
});
