import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { confirmEmailChange, deleteTestAccount, registerAccount } from './helpers/email';
import { accessibility, responsive } from './helpers/viewports';

function diagnostics(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // Firefox reports NS_BINDING_ABORTED font loads as console errors on SSO redirects.
    const cancelledFont = /downloadable font: download failed.*status=2152398850/.test(
      message.text(),
    );
    if (message.type() === 'error' && !cancelledFont) errors.push(message.text());
  });
  page.on('requestfailed', (request) => {
    if (!/ABORTED|NS_BINDING_ABORTED|cancelled/i.test(request.failure()?.errorText || ''))
      errors.push(`${request.url()}: ${request.failure()?.errorText}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
  });
  return errors;
}

async function account(page: Page) {
  await page.locator('summary').click();
  await page.getByRole('link', { name: 'Manage account' }).click();
  await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Your account · Kansodo');
  await expect(page.getByRole('main')).toBeFocused();
}

async function section(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: 'Account settings' })
    .getByRole('button', { name, exact: true })
    .click();
  await expect(page.getByText(/^Loading your/)).toHaveCount(0);
}

async function textReflow(page: Page) {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  try {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const outside = await page.locator('button, input, select, textarea').evaluateAll((elements) =>
      elements
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && (box.left < -1 || box.right > innerWidth + 1);
        })
        .map((element) => element.outerHTML.slice(0, 160)),
    );
    expect(outside).toEqual([]);
    const publicHeader = page.locator('.welcome-header, #kc-header');
    if (await publicHeader.isVisible()) {
      expect(await publicHeader.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    const brand = page.locator('.app-shell .brand:visible');
    if (await page.locator('.profile-menu summary').isVisible()) {
      const nav = page.getByRole('navigation', { name: 'Task views' });
      const navBounds = (await nav.boundingBox())!;
      const main = (await page.locator('main').boundingBox())!;
      expect(navBounds.y + navBounds.height).toBeLessThanOrEqual(main.y);
      expect(await nav.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      const wordmark = (await brand.boundingBox())!;
      const account = (await page.locator('.profile-menu summary').boundingBox())!;
      expect(
        wordmark.x + wordmark.width <= account.x ||
          account.x + account.width <= wordmark.x ||
          wordmark.y + wordmark.height <= account.y ||
          account.y + account.height <= wordmark.y,
        'The account control must not cover the wordmark when text is enlarged',
      ).toBe(true);
    }
  } finally {
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  }
}

async function recovery(page: Page) {
  const exceptions: string[] = [];
  page.on('pageerror', (error) => exceptions.push(error.message));
  const todos = '**/api/todos{,?*}';
  // Fault injection is isolated from the normal workflow's network diagnostics.
  await page.route(todos, (route) =>
    route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable.' } }),
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Check your connection');
  await expect(page.getByText('Temporarily unavailable.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New task', exact: true })).toBeDisabled();
  await page.unroute(todos);
  // Hold the real retry until the loading state is visible. A second navigation
  // here would also repeat SSO and could show a different request's skeleton.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(todos, async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await Promise.all([
      page.waitForRequest(todos),
      page.getByRole('button', { name: 'Retry', exact: true }).click(),
    ]);
    await expect(page.getByText('Gathering your tasks…', { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.task-row')).toHaveCount(2);
  await page.unroute(todos);
  await page.route(todos, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { detail: 'Please try saving again.' } })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await page.getByLabel('Task name').fill('Keep my draft');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Please try saving again.');
  await expect(page.getByLabel('Task name')).toHaveValue('Keep my draft');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.unroute(todos);
  await page.reload();
  await expect(page.locator('.task-row')).toHaveCount(2);
  await expect(page.getByText('Keep my draft', { exact: true })).toHaveCount(0);
  await page.route('**/api/account', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Profile unavailable.' } }),
  );
  await page.goto('/account');
  await expect(page.getByRole('alert')).toHaveText('Profile unavailable.');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
  await page.unroute('**/api/account');
  await page.reload();
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue('Alex');
  expect(exceptions).toEqual([]);
}

test('public pages reflow, validate sign-in, and support keyboard navigation', async ({ page }) => {
  const errors = diagnostics(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create your account' })).toBeVisible();
  await responsive(page, 'welcome');
  await textReflow(page);
  await page.getByRole('button', { name: 'Sign in', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#username')).toBeVisible();
  await responsive(page, 'sign-in');
  await expect(page.locator('#kc-login')).toBeEnabled();
  await page.locator('#username').fill(`missing-${randomUUID()}@example.com`);
  await page.locator('#password').fill('Wrong-password-2026!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#input-error-username')).toBeVisible();
  await accessibility(page);
  await page.getByRole('link', { name: 'Forgot Password?' }).click();
  await page.locator('#username').clear();
  await expect(page.locator('#kc-reset-password-form [type=submit]')).toBeEnabled();
  await page.getByRole('link', { name: 'Back to login' }).click();
  await page.getByRole('link', { name: 'Create account', exact: true }).click();
  await expect(page.locator('#email')).toBeVisible();
  await expect(page.locator('#firstName')).toBeHidden();
  await expect(page.locator('#lastName')).toBeHidden();
  await responsive(page, 'registration');
  const register = page.locator('#kc-register-form input[type=submit]');
  await expect(register).toBeEnabled();
  await page.locator('#email').fill('example@example.com');
  await page.locator('#password').fill('short');
  await page.locator('#password-confirm').fill('short');
  await expect(register).toBeEnabled();
  await page.locator('#password').fill('Example-long-password');
  await expect(register).toBeEnabled();
  await page.locator('#password-confirm').fill('Example-long-password');
  await expect(register).toBeEnabled();
  await textReflow(page);
  await page.getByRole('link', { name: 'Back to Kansodo' }).click();
  await expect(page.getByRole('button', { name: 'Create your account' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('task and account workflows remain usable on mobile, tablet, and desktop', async ({
  page,
  context,
}, info) => {
  const errors = diagnostics(page);
  let email = `ui-${randomUUID()}@example.com`;
  let password = `Audit-${randomUUID()}!`;
  const authOrigin = await registerAccount(page, email, password);
  const emailCooldownEndsAt = Date.now() + 60_000;
  try {
    await expect(page.getByRole('button', { name: 'New task', exact: true })).toBeEnabled();
    await responsive(page, 'empty-tasks');
    const newTask = page.getByRole('button', { name: 'New task', exact: true });
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(newTask).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await newTask.click();
    await expect(page.getByLabel('Task name')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeDisabled();
    await responsive(page, 'task-editor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.getByRole('button', { name: 'Choose due date', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Due date calendar' })).toBeVisible();
    await expect(page.getByRole('columnheader').first()).toHaveAccessibleName('Sunday');
    const focusedDate = await page.locator('.date-calendar button:focus').getAttribute('data-date');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.date-calendar button:focus')).not.toHaveAttribute(
      'data-date',
      focusedDate!,
    );
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: /^Due date/ })).not.toHaveValue('');
    await page.getByRole('button', { name: 'Choose due date', exact: true }).click();
    await page.getByRole('button', { name: 'Clear date', exact: true }).click();
    await expect(page.getByRole('textbox', { name: /^Due date/ })).toHaveValue('');
    await page.getByRole('button', { name: 'Choose due date', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('group', { name: 'Due date calendar' })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toBeVisible();
    // Native dialog traps focus and prevents background scrolling.
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(4, 300);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await page.getByRole('button', { name: 'Close dialog' }).focus();
    for (let step = 0; step < 9; step++) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(
          () =>
            document.activeElement === document.body ||
            document.querySelector('dialog')!.contains(document.activeElement),
        ),
      ).toBe(true);
    }
    // The last Tab may land inside the tag picker. Exercise both Escape levels.
    const tags = page.getByRole('textbox', { name: 'Tags', exact: true });
    const chooseTags = page.getByRole('button', { name: 'Choose tags' });
    await tags.focus();
    await expect(chooseTags).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(chooseTags).toHaveAttribute('aria-expanded', 'false');
    await expect(tags).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(newTask).toBeFocused();
    for (const [title, priority, due] of [
      ['Plan a quiet morning', 'high', '2099-01-01'],
      ['Read a chapter', 'low', ''],
      ['A'.repeat(200), 'medium', '2025-01-01'],
    ]) {
      await newTask.click();
      await page.getByLabel('Task name').fill(title);
      await page
        .getByRole('textbox', { name: 'Description', exact: true })
        .fill('A long note that should be truncated gracefully. '.repeat(10));
      await page.getByLabel('Priority', { exact: true }).selectOption(priority);
      if (due) await page.getByRole('textbox', { name: /^Due date/ }).fill(due);
      if (title === 'Plan a quiet morning') {
        await page.getByRole('button', { name: 'Choose due date' }).click();
        await expect(page.getByRole('columnheader').first()).toHaveAccessibleName('Sunday');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('grid')).toHaveCount(0);
        await expect(page.getByRole('dialog')).toBeVisible();
      }
      await page.getByRole('button', { name: 'Add task', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await responsive(page, 'tasks');
    const previewTask = page.locator('.task-row').filter({
      has: page.getByRole('button', { name: 'Plan a quiet morning', exact: true }),
    });
    const unchecked = previewTask.getByRole('checkbox');
    await unchecked.hover();
    await expect(unchecked).not.toBeChecked();
    await expect(unchecked.locator('svg')).toHaveCSS('opacity', '0');
    const comfortableHeight = (await previewTask.boundingBox())!.height;
    await textReflow(page);
    await page.getByLabel('Search tasks').fill('quiet');
    await expect(page.locator('.task-title')).toHaveText(['Plan a quiet morning']);
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByLabel('Search tasks')).toBeFocused();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Low', exact: true }).check();
    await page.getByRole('button', { name: 'Show 1 task', exact: true }).click();
    await expect(page.locator('.task-title')).toHaveText(['Read a chapter']);
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.keyboard.press('Escape');
    await page.getByLabel('Sort tasks').selectOption('priority');
    await expect(page.locator('.task-title').first()).toHaveText('Plan a quiet morning');
    await page.getByRole('button', { name: 'Read a chapter', exact: true }).click();
    await page.getByLabel('Task name').fill('Read two chapters');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Mark Read two chapters as completed' }).click();
    await expect(page.getByRole('button', { name: 'Read two chapters', exact: true })).toHaveCount(
      0,
    );
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Completed/ })
      .click();
    await expect(
      page.getByRole('checkbox', { name: 'Mark Read two chapters as active' }),
    ).toBeChecked();
    await expect(page.locator('.task-row')).toHaveCount(1);
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Upcoming/ })
      .click();
    await expect(page.locator('.task-title')).toHaveText('Plan a quiet morning');
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Completed/ })
      .click();
    await page.getByRole('button', { name: 'Delete Read two chapters', exact: true }).click();
    await page.getByRole('button', { name: 'Keep task' }).click();
    await expect(
      page.getByRole('button', { name: 'Read two chapters', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Delete Read two chapters', exact: true }).click();
    await page.getByRole('button', { name: 'Delete task', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Read two chapters', exact: true })).toHaveCount(
      0,
    );
    await page.locator('summary').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('details')).not.toHaveAttribute('open');
    await expect(page.locator('summary')).toBeFocused();
    await page.setViewportSize({ width: 375, height: 667 });
    await account(page);
    await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeInViewport();
    await section(page, 'Password');
    const heading = page.getByRole('heading', { name: 'Password', exact: true });
    await expect(heading).toBeFocused();
    const currentPassword = page.getByLabel('Current password', { exact: true });
    await expect(currentPassword).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(currentPassword).toBeFocused();
    await section(page, 'Profile');
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByLabel('First name', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('First name', { exact: true })).not.toHaveAttribute('required');
    await expect(page.getByLabel('Last name', { exact: true })).not.toHaveAttribute('required');
    await page.getByLabel('First name', { exact: true }).fill('Alex');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Profile updated.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('First name', { exact: true })).toHaveValue('Alex');
    await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('');
    await page.getByLabel('First name', { exact: true }).fill('');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Profile updated.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('First name', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('');
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^My tasks/ })
      .click();
    await expect(
      page.getByText('Hello, there. Let’s make room for what matters.', { exact: true }),
    ).toBeVisible();
    await account(page);
    await expect(page.getByLabel('First name', { exact: true })).toHaveValue('');
    await responsive(page, 'profile');
    await textReflow(page);
    await page.getByLabel('First name', { exact: true }).fill('A'.repeat(255));
    await page.getByLabel('Last name', { exact: true }).fill('B'.repeat(255));
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Profile updated.', { exact: true })).toBeVisible();
    await page.getByLabel('First name', { exact: true }).fill('Alex');
    await page.getByLabel('Last name', { exact: true }).fill('Green');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
    const updatedEmail = `ui-${randomUUID()}@example.com`;
    const accountUrl = page.url();
    await page.getByLabel('Email', { exact: true }).fill(updatedEmail);
    await page.getByLabel('Current password', { exact: true }).fill(password);
    // Signup verification and address changes share a 60-second cooldown.
    await expect
      .poll(() => Date.now(), { timeout: 65_000, intervals: [1000] })
      .toBeGreaterThanOrEqual(emailCooldownEndsAt);
    await page.getByRole('button', { name: 'Update email', exact: true }).click();
    // The previous profile-save toast may still be visible.
    const emailStatus = page.getByRole('status').filter({ hasText: updatedEmail });
    await expect(emailStatus).toBeVisible();
    await expect(emailStatus).toContainText(
      `Email confirmation sent to ${updatedEmail}. Confirm it, then refresh this page.`,
    );
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    await expect(page.getByLabel('Current password', { exact: true })).toHaveValue('');
    await expect(page).toHaveURL(accountUrl);
    await page.reload();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    const confirmation = await context.newPage();
    try {
      await confirmEmailChange(confirmation, updatedEmail, authOrigin);
    } finally {
      await confirmation.close();
    }
    email = updatedEmail;
    await page.reload();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    await section(page, 'Password');
    await page.getByLabel('Current password', { exact: true }).fill(password);
    const replacement = page.getByLabel('New password', { exact: true });
    const confirmationField = page.getByLabel('Confirm new password', { exact: true });
    await replacement.fill('short');
    await expect(replacement).toHaveJSProperty(
      'validationMessage',
      'Use at least 12 characters for your new password.',
    );
    await replacement.fill(password);
    await confirmationField.fill('short');
    await expect(confirmationField).toHaveJSProperty(
      'validationMessage',
      'Your new passwords don’t match.',
    );
    await confirmationField.fill('Nonmatching-password!');
    await confirmationField.blur();
    await expect(page.getByRole('button', { name: 'Change password', exact: true })).toBeDisabled();
    await expect(page.getByRole('alert')).toHaveText('Your new passwords don’t match.');
    await accessibility(page);
    const updatedPassword = `Updated-${randomUUID()}!`;
    await replacement.fill(updatedPassword);
    await confirmationField.fill(updatedPassword);
    await page.getByRole('button', { name: 'Change password', exact: true }).click();
    await expect(
      page.getByText('Password changed successfully. Sign in with your new password.', {
        exact: true,
      }),
    ).toBeVisible();
    password = updatedPassword;
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('#username').fill(email);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await account(page);
    await section(page, 'Preferences');
    await responsive(page, 'preferences');
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const days = page.getByRole('group', { name: 'Working days' }).getByRole('button');
    await expect(days).toHaveCount(7);
    expect(
      await days.evaluateAll((buttons) =>
        buttons.every((button) => button.scrollWidth <= button.clientWidth),
      ),
    ).toBe(true);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await page.setViewportSize({ width: 1920, height: 900 });
    const timezone = page.getByRole('combobox', { name: 'Timezone', exact: true });
    await timezone.click();
    await timezone.fill('new york');
    await expect(page.getByRole('option', { name: 'America/New York', exact: true })).toBeVisible();
    await accessibility(page);
    await timezone.press('Enter');
    await expect(timezone).toHaveValue('America/New York');
    await timezone.click();
    await timezone.fill('No such timezone');
    await expect(page.getByText('No timezones found.', { exact: true })).toBeVisible();
    await timezone.press('Escape');
    await expect(timezone).toHaveValue('America/New York');
    await page.getByLabel('Default priority', { exact: true }).selectOption('high');
    await expect(page.getByRole('combobox', { name: 'List density', exact: true })).toHaveValue(
      'comfortable',
    );
    const descriptionPreview = page.getByRole('combobox', {
      name: 'Description preview',
      exact: true,
    });
    await expect(descriptionPreview).toHaveValue('show');
    await page.getByRole('combobox', { name: 'List density', exact: true }).selectOption('compact');
    await descriptionPreview.selectOption('hide');
    await expect(page.getByLabel('Week starts on')).toHaveValue('sunday');
    await page.getByLabel('Week starts on').selectOption('wednesday');
    await page.getByLabel('Date format').selectOption('DD/MM/YYYY');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
    await section(page, 'Preferences');
    await expect(page.getByLabel('Default priority', { exact: true })).toHaveValue('high');
    await expect(page.getByRole('combobox', { name: 'List density', exact: true })).toHaveValue(
      'compact',
    );
    await expect(descriptionPreview).toHaveValue('hide');
    await expect(timezone).toHaveValue('America/New York');
    await expect(page.getByLabel('Week starts on', { exact: true })).toHaveValue('wednesday');
    await expect(page.getByLabel('Date format', { exact: true })).toHaveValue('DD/MM/YYYY');
    await page.getByRole('button', { name: /^My tasks/ }).click();
    await expect(page.locator('.task-list')).toHaveClass(/task-list-compact/);
    await expect(page.locator('.task-text > p')).toHaveCount(0);
    await expect(previewTask).toBeVisible();
    expect((await previewTask.boundingBox())!.height).toBeLessThan(comfortableHeight);
    await page.getByRole('button', { name: 'Edit Plan a quiet morning', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Description', exact: true })).not.toHaveValue(
      '',
    );
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    await page.getByRole('button', { name: 'Choose due date' }).click();
    await expect(page.getByRole('columnheader').first()).toHaveAccessibleName('Wednesday');
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.getByRole('textbox', { name: /^Due date/ })).toHaveValue(
      /^\d{2}\/\d{2}\/\d{4}$/,
    );
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await account(page);
    await section(page, 'Active sessions');
    await expect(page.getByText('Current session', { exact: true })).toBeVisible();
    // A second real login lets the current account revoke an actual other session.
    const otherContext = await context.browser()!.newContext({ ignoreHTTPSErrors: true });
    try {
      const other = await otherContext.newPage();
      await other.goto(info.project.use.baseURL || new URL(page.url()).origin);
      await other.getByRole('button', { name: 'Sign in', exact: true }).click();
      await other.locator('#username').fill(email);
      await other.locator('#password').fill(password);
      const [tasks] = await Promise.all([
        other.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === '/api/todos',
        ),
        other.getByRole('button', { name: 'Sign in', exact: true }).click(),
      ]);
      expect(tasks.status()).toBe(200);
      const request = tasks.request();
      expect(request.headers().authorization).toMatch(/^Bearer .+/);
      await expect(other.getByRole('button', { name: 'New task', exact: true })).toBeEnabled();
      await section(page, 'Profile');
      await section(page, 'Active sessions');
      await expect(page.locator('.account-sessions li')).toHaveCount(2);
      await page.getByRole('button', { name: 'Sign out session', exact: true }).click();
      await expect(page.locator('.account-sessions li')).toHaveCount(1);
      // Revocation must reject the existing access token before its five-minute expiry.
      const revoked = await other.request.get(request.url(), {
        headers: { Authorization: request.headers().authorization },
      });
      expect(revoked.status()).toBe(401);
    } finally {
      await otherContext.close();
    }
    await section(page, 'Data');
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const download = await downloadEvent;
    try {
      expect(download.suggestedFilename()).toBe('kansodo-tasks.json');
      const data = JSON.parse(await readFile(await download.path(), 'utf8'));
      expect(data.version).toBe(2);
      expect(data.tasks).toHaveLength(2);
      expect(data.tasks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: 'Plan a quiet morning', priority: 'high' }),
          expect.objectContaining({ title: 'A'.repeat(200), priority: 'medium' }),
        ]),
      );
    } finally {
      await download.delete();
    }
    await page.getByRole('button', { name: 'Delete account', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Permanently delete account' })).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await accessibility(page);
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^My tasks/ })
      .click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    if (info.project.name !== 'firefox') {
      const mobileContext = await context.browser()!.newContext({
        ignoreHTTPSErrors: true,
        storageState: await context.storageState(),
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      try {
        const mobile = await mobileContext.newPage();
        await mobile.goto(new URL('/', page.url()).href);
        await expect(mobile.locator('.task-row')).toHaveCount(2);
        for (const width of [390, 834, 1024]) {
          await mobile.setViewportSize({ width, height: 1000 });
          expect(
            await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          const controls = mobile.locator('.task-checkbox, button.due-date, .task-actions button');
          // Both rows must offer completion, due date, edit, duplicate and delete.
          await expect(controls).toHaveCount(10);
          const sizes = await controls.evaluateAll((elements) =>
            elements.map((element) => {
              const { width, height } = element.getBoundingClientRect();
              return { width, height };
            }),
          );
          for (const size of sizes) {
            expect(size.width).toBeGreaterThanOrEqual(44);
            expect(size.height).toBeGreaterThanOrEqual(44);
          }
        }
        await mobile.setViewportSize({ width: 390, height: 844 });
        await mobile.getByRole('button', { name: 'New task', exact: true }).tap();
        await expect(mobile.getByLabel('Task name')).toBeFocused();
        await mobile.getByRole('button', { name: 'Cancel', exact: true }).tap();
      } finally {
        await mobileContext.close();
      }
    }
    const faultPage = await context.newPage();
    try {
      await recovery(faultPage);
    } finally {
      await faultPage.close();
    }
  } finally {
    // The suite only deletes the uniquely generated account it registered above.
    await deleteTestAccount(page, password);
  }
});
