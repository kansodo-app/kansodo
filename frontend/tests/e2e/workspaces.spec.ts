import { expect, type Page } from '@playwright/test';
import { test } from './helpers/email';
import { responsive } from './helpers/viewports';

async function switchWorkspace(page: Page, name: string) {
  await page.getByRole('button', { name: /^Switch workspace/ }).click();
  await page
    .getByRole('group', { name: 'Your workspaces' })
    .getByRole('button', {
      name: new RegExp(`^${name}`),
    })
    .click();
  await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
    `Switch workspace, current: ${name}`,
  );
  await expect(page.getByText('Gathering your tasks…', { exact: true })).toHaveCount(0);
}

async function addTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await expect(page.getByLabel('Task name')).toBeFocused();
  await page.getByLabel('Task name').fill(title);
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
}

test('private workspaces isolate tasks and remain usable on desktop and mobile', async ({
  page,
  register,
  baseURL,
}) => {
  const errors: string[] = [];
  const blockedApiOrigins: string[] = [];
  const appOrigin = new URL(baseURL!).origin;
  // Background API requests must work when a separate API port is unreachable
  // or its certificate has no browser exception, including on /account reloads.
  const externalApi = (url: URL) => url.pathname.includes('/api/') && url.origin !== appOrigin;
  await page.route(externalApi, (route) => {
    blockedApiOrigins.push(new URL(route.request().url()).origin);
    return route.abort('connectionrefused');
  });
  page.on('pageerror', (error) => errors.push(`${error.stack || error.message} (${page.url()})`));
  const email = await register('workspace');
  try {
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New task', exact: true })).toBeEnabled();
    await expect(
      page.getByText("Hello, there. Let's make room for what matters.", { exact: true }),
    ).toBeVisible();
    await page.goto('/account');
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    await page.reload();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    await page.getByLabel('First name', { exact: true }).fill('Alex');
    await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Profile updated.', { exact: true })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^My tasks/ })
      .click();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Personal',
    );
    await expect(
      page.getByText("Hello, Alex. Let's make room for what matters.", { exact: true }),
    ).toBeVisible();
    await addTask(page, 'Book a dentist appointment');
    await page.getByRole('button', { name: 'Analytics', exact: true }).click();
    const analytics = page.getByRole('region', { name: 'Task analytics' });
    await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    // The heading renders before the report request has finished.
    await expect(analytics.getByRole('heading', { name: 'Daily completions' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    await expect(analytics.getByRole('heading', { name: 'Daily completions' })).toBeVisible();
    await expect(
      analytics.getByRole('heading', { name: /^(Productivity|Daily completions|Workload)$/ }),
    ).toHaveText(['Productivity', 'Daily completions', 'Workload']);
    await expect(
      analytics.locator('a, button:not([data-day], .report-info button, .chart-legend button)'),
    ).toHaveCount(0);
    const info = analytics.getByRole('button', { name: 'About Punctuality' });
    await info.hover();
    await expect(analytics.getByRole('tooltip')).toContainText('On-time completion rate');
    await page.keyboard.press('Escape');
    await expect(analytics.getByRole('tooltip')).toHaveCount(0);
    await expect(
      analytics.getByText(
        'Complete a task or choose another date range to see weekday totals and streaks.',
      ),
    ).toBeVisible();
    const cells = analytics.locator('button[data-day]');
    await expect(cells).toHaveCount(30);
    await cells.last().click();
    await expect(page.getByRole('dialog')).toContainText('No completions on this day.');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await analytics.locator('.metric').filter({ hasText: 'Created' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const chart = analytics.getByRole('group', { name: /Task activity/ });
    const created = analytics
      .getByRole('group', { name: 'Visible activity' })
      .getByRole('button', { name: 'Created' });
    await expect(created).toHaveAttribute('aria-pressed', 'true');
    await created.press('Space');
    await expect(created).toHaveAttribute('aria-pressed', 'false');
    await chart.hover();
    await expect(chart.getByRole('tooltip')).not.toContainText('Created');
    await analytics.getByRole('button', { name: 'Reset filters' }).click();
    await expect(created).toHaveAttribute('aria-pressed', 'true');
    await chart.hover();
    await expect(chart.getByRole('tooltip')).toContainText('Completed');
    await chart.press('End');
    await expect(chart.getByRole('tooltip')).toContainText('Created 1');
    await chart.press('Escape');
    await expect(chart.getByRole('tooltip')).toHaveCount(0);
    const grids = analytics.locator('.report-grid:has(section)');
    await expect(grids.first()).toBeVisible();
    for (const grid of await grids.all()) {
      const widths = await grid
        .locator('section')
        .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().width));
      expect(widths.length).toBeGreaterThan(1);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
    }
    await analytics.getByLabel('Date range').selectOption('custom');
    await analytics.getByRole('button', { name: 'Choose start date' }).click();
    await analytics.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(cells).toHaveCount(1);
    await analytics.getByRole('button', { name: 'Choose end date' }).click();
    await expect(analytics.locator('[data-date]:enabled')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(analytics.getByRole('grid')).toHaveCount(0);
    await page.getByRole('button', { name: /^My tasks/ }).click();
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Create workspace' }),
    ).toBeDisabled();
    await page.getByLabel('Name', { exact: true }).fill('Work');
    const description = page.getByText('Tasks stay separate in each workspace.', { exact: true });
    await expect(description).toHaveCount(1);
    await expect(page.getByRole('radio', { name: 'Folder', exact: true })).toBeChecked();
    await page.getByRole('radio', { name: 'Folder', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Briefcase', exact: true })).toBeChecked();
    await page.getByRole('radio', { name: 'Nature', exact: true }).check();
    await page.getByRole('radio', { name: 'Mint', exact: true }).check();

    await responsive(page, 'workspace-create');
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );
    await expect(
      page.getByText("Hello, Alex. Let's make room for what matters.", { exact: true }),
    ).toBeVisible();
    await expect(page.locator('.task-row')).toHaveCount(0);
    await expect(page.locator('.overview-item').first().locator('strong')).toContainText('0');
    await addTask(page, 'Review the launch checklist');
    await expect(
      page.getByRole('button', { name: 'Book a dentist appointment', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    // The open popover covers controls audited separately on the underlying page.
    await responsive(page, 'workspace-switcher', '.workspace-dropdown');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toBeFocused();

    await page.getByRole('button', { name: 'New task', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Create task', exact: true })).toBeVisible();
    await expect(page.getByLabel('Task name')).toBeFocused();
    const workspaceSelect = page.getByRole('combobox', { name: 'Workspace', exact: true });
    await expect(workspaceSelect.locator('option:checked')).toHaveText('Work');
    await page.getByLabel('Task name').fill('Prepare the weekly plan');
    await workspaceSelect.selectOption({ label: 'Personal' });
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Personal',
    );
    await expect(
      page.getByRole('button', { name: 'Prepare the weekly plan', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Edit Prepare the weekly plan', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit task', exact: true })).toBeVisible();
    await expect(page.getByLabel('Task name')).not.toBeFocused();
    await expect(workspaceSelect.locator('option:checked')).toHaveText('Personal');
    await workspaceSelect.selectOption({ label: 'Work' });
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );
    await expect(
      page.getByRole('button', { name: 'Prepare the weekly plan', exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Prepare the weekly plan', exact: true }),
    ).toBeVisible();
    await switchWorkspace(page, 'Personal');
    await expect(
      page.getByRole('button', { name: 'Prepare the weekly plan', exact: true }),
    ).toHaveCount(0);
    await switchWorkspace(page, 'Work');
    await page.getByRole('button', { name: 'Delete Prepare the weekly plan', exact: true }).click();
    await page.getByRole('button', { name: 'Delete task', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Prepare the weekly plan', exact: true }),
    ).toHaveCount(0);

    await page.getByLabel('Search tasks').fill('launch');
    await switchWorkspace(page, 'Personal');
    await expect(page.getByLabel('Search tasks')).toHaveValue('');
    await expect(
      page.getByRole('button', { name: 'Book a dentist appointment', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Review the launch checklist', exact: true }),
    ).toHaveCount(0);
    await switchWorkspace(page, 'Work');
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );
    await expect(
      page.getByRole('button', { name: 'Review the launch checklist', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('checkbox', { name: 'Mark Review the launch checklist as completed' })
      .click();
    await expect(page.locator('.task-row')).toHaveCount(0);
    await page.getByRole('button', { name: 'Analytics', exact: true }).click();
    await analytics.getByLabel('Date range').selectOption('today');
    const hours = analytics.getByRole('group', { name: 'Completions by hour' });
    await expect(hours.locator('button')).toHaveCount(24);
    const completedHour = hours.getByRole('button', { name: /1 completed/ });
    await expect(completedHour).toBeVisible();
    await expect(chart).toHaveAccessibleName(/grouped hourly/);
    await expect(chart.locator('polyline').first()).toHaveAttribute('points', /^(\S+ ){22,24}\S+$/);
    await expect(analytics.locator('.metric').filter({ hasText: 'Punctuality' })).toContainText(
      'No completions with due dates',
    );
    await completedHour.press('Enter');
    const hourly = page.getByRole('dialog', { name: 'Hourly completions' });
    const result = hourly.getByRole('button', { name: /Review the launch checklist/ });
    await result.click();
    await expect(page.getByRole('dialog', { name: 'Edit task' })).toBeVisible();
    await expect(page.getByLabel('Task name')).toHaveValue('Review the launch checklist');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(result).toBeFocused();
    await hourly.getByRole('button', { name: 'Close', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Completed/ })
      .click();
    await expect(
      page.getByRole('button', { name: 'Review the launch checklist', exact: true }),
    ).toBeVisible();
    for (const target of ['Personal', 'Work']) {
      await page
        .getByRole('button', { name: 'Edit Review the launch checklist', exact: true })
        .click();
      await workspaceSelect.selectOption({ label: target });
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
        `Switch workspace, current: ${target}`,
      );
      await expect(
        page
          .getByRole('navigation', { name: 'Task views' })
          .getByRole('button', { name: /^Completed/ }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(
        page.getByRole('checkbox', { name: 'Mark Review the launch checklist as active' }),
      ).toBeChecked();
    }
    await switchWorkspace(page, 'Personal');
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Completed/ })
      .click();
    await expect(page.locator('.task-row')).toHaveCount(0);

    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('work');
    await page.getByRole('radio', { name: 'Travel', exact: true }).check();
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('already have a workspace');
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('work');
    await expect(page.getByRole('radio', { name: 'Travel', exact: true })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toBeFocused();
    await page.goto('/account');
    const accountNavigation = page.getByRole('navigation', { name: 'Account settings' });
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    const preferredWorkspace = page.getByRole('combobox', {
      name: 'Preferred workspace',
      exact: true,
    });
    await expect(preferredWorkspace).toHaveValue('');
    await preferredWorkspace.selectOption({ label: 'Work' });
    await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
    await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );
    await page.reload();
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    await expect(preferredWorkspace.locator('option:checked')).toHaveText('Work');
    await page.goto('/');
    await switchWorkspace(page, 'Personal');
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Work',
    );

    await page.goto('/account');
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    await preferredWorkspace.selectOption('');
    await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
    await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
    await page.goto('/');
    await switchWorkspace(page, 'Personal');
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Personal',
    );
    // Keep the preference while editing and deleting the preferred workspace.
    await page.goto('/account');
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    await preferredWorkspace.selectOption({ label: 'Work' });
    await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
    await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await page.getByRole('button', { name: 'Edit workspace', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit workspace', exact: true })).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Work');
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
    await page.getByLabel('Name', { exact: true }).fill('Projects');
    await page.getByRole('radio', { name: 'Art', exact: true }).check();
    await page.getByRole('radio', { name: 'Plum', exact: true }).check();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Projects',
    );
    await expect(preferredWorkspace.locator('option:checked')).toHaveText('Projects');
    await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
    await page.reload();
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    await expect(preferredWorkspace.locator('option:checked')).toHaveText('Projects');
    await page.getByLabel('Default priority', { exact: true }).selectOption('high');
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await page.getByRole('button', { name: 'Delete workspace', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Delete workspace?', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('combobox', { name: 'Move tasks to', exact: true }).locator('option:checked'),
    ).toHaveText('Personal');
    await responsive(page, 'workspace-delete');
    await page.getByRole('button', { name: 'Keep workspace', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await page.getByRole('button', { name: 'Delete workspace', exact: true }).click();
    await page.getByRole('button', { name: 'Delete workspace', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveAccessibleName(
      'Switch workspace, current: Personal',
    );
    await expect(preferredWorkspace.locator('option:checked')).toHaveText('Personal');
    await expect(page.getByLabel('Default priority', { exact: true })).toHaveValue('high');
    await page.reload();
    await accountNavigation.getByRole('button', { name: 'Preferences', exact: true }).click();
    await expect(preferredWorkspace.locator('option:checked')).toHaveText('Personal');
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^Completed/ })
      .click();
    await expect(
      page.getByRole('button', { name: 'Review the launch checklist', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('checkbox', { name: 'Mark Review the launch checklist as active' }),
    ).toBeChecked();
    await page
      .getByRole('navigation', { name: 'Task views' })
      .getByRole('button', { name: /^My tasks/ })
      .click();
    await expect(
      page.getByRole('button', { name: 'Book a dentist appointment', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: /^Switch workspace/ }).click();
    await expect(
      page
        .getByRole('group', { name: 'Your workspaces' })
        .getByRole('button', { name: /^Projects/ }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete workspace', exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByRole('button', { name: 'Edit workspace', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
    expect(blockedApiOrigins).toEqual([]);
  } finally {
    await page.unroute(externalApi);
  }
});
