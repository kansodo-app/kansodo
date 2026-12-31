import { expect, type Locator } from '@playwright/test';
import { test } from './helpers/email';
import { accessibility } from './helpers/viewports';

async function controlStyle(control: Locator) {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      borderRadius: style.borderRadius,
    };
  });
}

test('toolbar controls stay aligned and settings use consistent filters', async ({
  page,
  register,
}) => {
  await register('controls');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const resize = (width: number) => page.setViewportSize({ width, height: 900 });
  await resize(1440);
  await expect(button('New task')).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  const search = page.locator('.task-toolbar .search-box');
  const initial = await search.boundingBox();
  await button('Filters').hover();
  expect(await search.boundingBox()).toEqual(initial);
  await button('Filters').click();
  await page.getByRole('combobox', { name: 'Due date' }).selectOption('custom');
  const panel = page.getByRole('dialog', { name: 'Filters' });
  for (const width of [1440, 390]) {
    await resize(width);
    const fields = panel.locator('select, .tag-input, .date-picker-input input');
    const heights = await fields.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().height),
    );
    expect(new Set(heights).size).toBe(1);
  }
  await page.keyboard.press('Escape');
  const newTask = await controlStyle(button('New task'));
  const taskSearch = await controlStyle(search);
  await page.goto('/account');
  await button('Tags').click();
  await expect(button('New tag')).toBeEnabled();
  expect(await controlStyle(button('New tag'))).toEqual(newTask);
  expect(await controlStyle(page.locator('.tag-toolbar .search-box'))).toEqual(taskSearch);

  await resize(1440);
  const sort = await controlStyle(page.getByLabel('Sort tags'));
  await button('Developer').click();
  await button('Activity').click();
  const token = page.getByLabel('Filter by token');
  expect(await controlStyle(token)).toEqual(sort);
  await resize(1101);
  const filters = page.locator('.token-filters');
  const last = filters.locator('label').last();
  const group = (await filters.boundingBox())!;
  const field = (await last.boundingBox())!;
  expect(field.x + field.width).toBeCloseTo(group.x + group.width, 0);
  await resize(1440);
  await button('Usage').click();
  expect(await controlStyle(page.getByLabel('Filter usage by token'))).toEqual(sort);
});

test('preferences opened before loading finishes keep the first field and actions visible', async ({
  page,
  register,
}) => {
  await register('slow-preferences');
  await page.setViewportSize({ width: 320, height: 568 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/account/preferences', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/account');
    await page.getByRole('button', { name: 'Preferences', exact: true }).click();
    await expect(page.getByText('Loading your preferences…')).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByLabel('Appearance', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Save preferences' })).toBeInViewport({ ratio: 1 });
});

test('preference actions stay visible while the settings scroll', async ({ page, register }) => {
  await register('sticky-preferences');
  await page.goto('/account');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const save = button('Save preferences');
  const reset = button('Reset to defaults');
  await page.setViewportSize({ width: 320, height: 568 });
  await button('Preferences').click();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(reset).toBeInViewport({ ratio: 1 });

  const appearance = page.getByLabel('Appearance', { exact: true });
  await expect(appearance).toBeInViewport({ ratio: 1 });
  const firstField = (await appearance.boundingBox())!;
  expect(firstField.y + firstField.height).toBeLessThan((await reset.boundingBox())!.y);

  // Stacked actions must leave space for fields when text is enlarged.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const actions = page.locator('.preference-actions');
  await expect(actions).toHaveCSS('position', 'static');
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(actions).toHaveCSS('position', 'sticky');

  const priority = page.getByLabel('Default priority', { exact: true });
  const status = page.getByText('Unsaved changes', { exact: true });
  await expect(status).toHaveCount(0);
  await priority.selectOption('high');
  await expect(status).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    window.scrollTo(0, 0);
  });
  await appearance.focus();
  await page.keyboard.press('Tab');
  const density = page.getByLabel('List density', { exact: true });
  await expect(density).toBeFocused();
  await expect(density).toBeInViewport({ ratio: 1 });
  const field = (await density.boundingBox())!;
  const footer = (await page.locator('.preference-actions').boundingBox())!;
  expect(field.y + field.height).toBeLessThanOrEqual(footer.y);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await expect(reset).toBeInViewport({ ratio: 1 });
  await reset.click();
  await expect(status).toHaveCount(0);
  await button('Undo reset').click();
  await expect(priority).toHaveValue('high');
  for (const width of [320, 390, 490, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 840 });
    await priority.evaluate((field) => field.scrollIntoView({ block: 'center' }));
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(reset).toBeInViewport({ ratio: 1 });
    await expect(status).toBeInViewport({ ratio: 1 });
    expect((await reset.boundingBox())!.y).toBe((await save.boundingBox())!.y);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await page.getByLabel('Show Analytics in sidebar').boundingBox())!;
    expect(last.y + last.height).toBeLessThan((await reset.boundingBox())!.y);
    await expect(save).toBeInViewport({ ratio: 1 });
  }
  await save.click();
  const notice = page.getByText('Preferences saved.', { exact: true });
  await expect(notice).toBeVisible();
  await expect(status).toHaveCount(0);
  const box = (await notice.boundingBox())!;
  expect(box.y + box.height).toBeLessThan((await save.boundingBox())!.y);
});

test('dark preferences keep pending edits and long timezones readable', async ({
  page,
  register,
}) => {
  await register('appearance');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/account');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Preferences').click();
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeInViewport();
  await accessibility(page, '.preference-actions');

  const timezone = page.getByRole('combobox', { name: 'Timezone' });
  await timezone.click();
  await timezone.fill('Rio Gallegos');
  await timezone.press('Enter');
  const value = timezone.locator('..').locator('.field-value');
  await expect(value).toHaveAttribute('data-value', 'America/Argentina/Rio Gallegos');
  expect((await value.boundingBox())!.height).toBeGreaterThan(70);
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button('Save preferences').click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();
  await page.reload();
  await button('Preferences').click();
  await expect(timezone).toHaveValue('America/Argentina/Rio Gallegos');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('sidebar preview matches navigation and the whole checkbox label toggles', async ({
  page,
  register,
}) => {
  await register('preferences');
  await page.goto('/account');
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const checkbox = page.getByLabel('Show Today in sidebar');
  await expect(checkbox).toBeChecked();
  const preview = page.getByRole('rowheader', { name: 'Today' });
  const nav = page.locator('.main-nav').getByRole('button', { name: 'Today' });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const { fontSize, fontWeight, color } = await controlStyle(nav);
    expect(await controlStyle(preview)).toMatchObject({ fontSize, fontWeight, color });
  }
  const label = page.locator('label').filter({ has: checkbox });
  expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await label.click({ position: { x: 5, y: 5 } });
  await expect(checkbox).not.toBeChecked();
  await expect(page.getByLabel('Show task count for Today')).toBeDisabled();
  await label.click({ position: { x: 5, y: 5 } });
  await expect(checkbox).toBeChecked();
});

test('long workspace and series selections remain readable on phones', async ({
  page,
  register,
}) => {
  await register('long-selections');
  await page.setViewportSize({ width: 320, height: 720 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const switcher = page.getByRole('button', { name: /^Switch workspace/ });
  const workspace = 'North America product planning and operations — West Coast';
  await switcher.click();
  await button('Create workspace').click();
  await page.getByLabel('Name', { exact: true }).fill(workspace);
  await button('Create workspace').click();
  await expect(switcher).toHaveAccessibleName('Switch workspace, current: ' + workspace);
  await switcher.click();
  for (const action of ['Create workspace', 'Edit workspace', 'Delete workspace']) {
    await expect(button(action)).toHaveCSS('font-size', '16px');
    expect((await button(action).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await page.keyboard.press('Escape');

  await button('New task').click();
  const selection = page.getByRole('combobox', { name: 'Workspace', exact: true });
  const display = selection.locator('..').locator('.field-value');
  await expect(display).toHaveAttribute('data-value', workspace);
  const wrappedHeight = (await selection.boundingBox())!.height;
  await selection.selectOption({ label: 'Personal' });
  await expect(display).toHaveAttribute('data-value', 'Personal');
  expect(wrappedHeight).toBeGreaterThan((await selection.boundingBox())!.height);
  const title = "Summarize this week's reading and send feedback to the group";
  await page.getByLabel('Task name').fill(title);
  await page.getByLabel('Repeat', { exact: true }).selectOption('day');
  await button('Add task').click();
  await button(title).click();
  await button('Pause series').click();
  await button('Confirm pause').click();
  await button('Manage paused task ' + title).waitFor();
  await button('Analytics').click();
  const series = page.getByRole('combobox', { name: 'Series' });
  await series.fill('Summarize');
  await page.getByRole('option', { name: title + ' · paused' }).click();
  const value = page.locator('.series-picker .field-value');
  await expect(value).toHaveAttribute('data-value', title + ' · paused');
  expect((await series.boundingBox())!.height).toBeGreaterThan(70);
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('keyboard focus stays visible in menus and the enlarged task editor', async ({
  page,
  register,
}) => {
  await register('focus');
  const workspace = page.getByRole('button', { name: /^Switch workspace/ });
  await expect(workspace).toBeEnabled();
  await workspace.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const option = page.getByRole('group', { name: 'Your workspaces' }).getByRole('button').first();
  await expect(option).toBeFocused();
  await expect(option).toHaveCSS('outline-style', 'solid');
  // The option fills the scrolling list, so an outside outline would be clipped.
  expect(
    await option.evaluate((el) => {
      const style = getComputedStyle(el);
      return parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    }),
  ).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(workspace).toBeFocused();

  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  await filters.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Escape');
  await expect(filters).toBeFocused();

  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const create = page.getByRole('button', { name: 'New task', exact: true });
  await create.focus();
  await page.keyboard.press('Enter');
  const name = page.getByLabel('Task name');
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport({ ratio: 1 });
  await name.fill('Plan the week');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Plan the week', exact: true })).toBeVisible();
});
