import { expect } from '@playwright/test';
import { test } from './helpers/email';

test('the tag picker arrow stays on the first row as tags wrap', async ({ page, register }) => {
  await register('tag-wrap');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const names = ['Accommodation', 'Appointments', 'Family', 'Shopping'];
  const arrow = button('Choose tags');
  async function checkArrow() {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const field = (await page.locator('.tag-input').boundingBox())!;
      const toggle = (await arrow.boundingBox())!;
      expect(toggle.x + toggle.width).toBeCloseTo(field.x + field.width - 2, 0);
      expect(toggle.y).toBeCloseTo(field.y + 2, 0);
      expect(Math.min(toggle.width, toggle.height)).toBeGreaterThanOrEqual(44);
    }
  }

  await button('New task').click();
  await expect(page.getByLabel('Task name')).toBeFocused();
  await page.getByLabel('Task name').fill('Plan a trip');
  await arrow.click();
  await button('Create new tag').click();
  await expect(page.getByLabel('Tag name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(arrow).toBeFocused();
  await expect(arrow).toHaveAttribute('aria-expanded', 'false');
  for (const name of names) {
    await page.getByRole('textbox', { name: 'Tags', exact: true }).fill(name);
    await button('Create new tag').click();
    await button('Create tag').click();
    await expect(button('Remove tag ' + name)).toBeVisible();
    await expect(arrow).toBeFocused();
  }
  await checkArrow();
  await button('Add task').click();
  await button('Plan a trip').click();
  await checkArrow();
  await button('Cancel').click();
  await button('Filters').click();
  await arrow.click();
  for (const name of names) {
    await page.locator('.tag-options').getByRole('button', { name, exact: true }).click();
    await expect(arrow).toHaveAttribute('aria-expanded', 'true');
  }
  await checkArrow();
  const family = page.locator('.tag-options').getByRole('button', { name: 'Family' });
  expect((await family.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await family.click();
  await expect(family).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(arrow).toHaveAttribute('aria-expanded', 'false');
  await arrow.click();
  await expect(family).toBeVisible();
  await arrow.click();
  await expect(arrow).toHaveAttribute('aria-expanded', 'false');
});

test('create tags in the task editor, filter and manage their assignments', async ({
  page,
  register,
}) => {
  await register('tags');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('New task').click();
  const taskName = page.getByLabel('Task name');
  const tagInput = page.getByRole('textbox', { name: 'Tags', exact: true });
  await expect(tagInput).toHaveJSProperty('placeholder', '');
  const styles = await taskName.evaluate((el) => {
    const style = getComputedStyle(el);
    return { font: style.font, height: style.height, padding: style.padding };
  });
  await expect(tagInput).toHaveCSS('font', styles.font);
  await expect(page.locator('.tag-input')).toHaveCSS('height', styles.height);
  await expect(page.locator('.tag-input')).toHaveCSS('padding', styles.padding);
  await taskName.fill('Settle invoices');
  await page.getByLabel('Repeat', { exact: true }).selectOption('month');
  for (const [tag, color] of [
    ['Finance', 'Sand'],
    ['Personal', 'Sage'],
  ]) {
    await tagInput.fill(tag);
    await button('Create new tag').click();
    await expect(page.getByLabel('Tag name')).toHaveValue(tag);
    await expect(page.getByRole('radio')).toHaveCount(13);
    await page.getByRole('radio', { name: color, exact: true }).check();
    await button('Create tag').click();
    await expect(button('Remove tag ' + tag)).toBeVisible();
  }
  await button('Add task').click();
  await expect(button('Filter by Personal')).toBeVisible();
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 850 });
    const minimum = width === 375 ? 44 : 24;
    const schedule = page.getByRole('button', { name: /View schedule for Settle invoices/ });
    for (const target of [button('Filter by Personal'), schedule]) {
      const box = await target.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(minimum);
      expect(box?.width).toBeGreaterThanOrEqual(minimum);
    }
    for (const selector of ['.priority-badge', '.repeat-label', '.tag-badge']) {
      const badge = page.locator('.task-row ' + selector).first();
      await expect(badge).toHaveCSS('height', '20px');
      await expect(badge).toHaveCSS('font-size', '12px');
      await expect(badge).toHaveCSS('padding', '4px 7px');
      await expect(badge).toHaveCSS('border-radius', '4px');
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await button('New task').click();
  await page.getByLabel('Task name').fill('Visit library');
  await button('Choose tags').click();
  await expect(button('Finance')).toBeInViewport({ ratio: 1 });
  await expect(button('Personal')).toBeInViewport({ ratio: 1 });
  await button('Personal').click();
  const remove = button('Remove tag Personal');
  expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(remove.locator('.tag-badge')).toHaveCSS('height', '20px');
  await button('Add task').click();
  await page.setViewportSize({ width: 1280, height: 850 });
  await expect(button('Visit library')).toBeVisible();
  await button('Filter by Finance').click();
  await expect(page.locator('.task-title')).toHaveText(['Settle invoices']);
  await button('Filters').click();
  await tagInput.click();
  await page
    .getByRole('dialog', { name: 'Filters' })
    .getByRole('button', { name: 'Personal', exact: true })
    .click();
  await expect(button('Show 2 tasks')).toBeEnabled();
  const any = page.getByRole('radio', { name: 'Any selected tag' });
  const all = page.getByRole('radio', { name: 'All selected tags' });
  await expect(any).toBeChecked();
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    const prioritySize = await page
      .locator('.filter-choices label')
      .first()
      .evaluate((label) => getComputedStyle(label).fontSize);
    await expect(page.locator('.tag-match label').first()).toHaveCSS('font-size', prioritySize);
    for (const radio of [any, all]) {
      await expect(radio).toHaveCSS('margin-top', '0px');
      await expect(radio).toHaveCSS('width', '16px');
    }
  }
  await page.getByText('All selected tags', { exact: true }).click();
  await expect(button('Choose tags')).toHaveAttribute('aria-expanded', 'false');
  await expect(all).toBeChecked();
  await all.press('ArrowLeft');
  await expect(any).toBeChecked();
  await any.press('ArrowRight');
  await expect(all).toBeChecked();
  await button('Show 1 task').click();
  await button('Filters').click();
  await button('Clear all').click();
  await button('Show 2 tasks').click();
  await page.goto('/account');
  await button('Tags').click();
  const names = page.locator('.tag-settings tbody td:first-child');
  await expect(names).toHaveText(['Finance', 'Personal']);
  await page.getByLabel('Sort tags').selectOption({ label: 'Name Z–A' });
  await expect(names).toHaveText(['Personal', 'Finance']);
  await page.setViewportSize({ width: 375, height: 740 });
  const count = (await button('View 2 tasks tagged Personal').boundingBox())!;
  expect(Math.min(count.width, count.height)).toBeGreaterThanOrEqual(44);
  await page.route(
    '**/tags/*/tasks?*',
    async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, total: 120 } });
    },
    { times: 1 },
  );
  await button('View 2 tasks tagged Personal').click();
  const toolbarSearch = page.locator('.tag-toolbar .search-box');
  const dialogSearch = page.getByRole('dialog').locator('.search-box');
  const height = await toolbarSearch.evaluate((el) => getComputedStyle(el).height);
  await expect(dialogSearch).toHaveCSS('height', height);
  const pages = page.getByRole('navigation', { name: 'Task pages' });
  await expect(pages).toBeVisible();
  await expect(pages.locator('.page-summary')).toHaveCSS('text-align', 'center');
  for (const width of [1280, 320, 375]) {
    await page.setViewportSize({ width, height: 740 });
    const offset = await pages.evaluate((nav) => {
      const first = nav.querySelector('button')!.getBoundingClientRect();
      const last = nav.querySelector('button:last-child')!.getBoundingClientRect();
      const bounds = nav.getBoundingClientRect();
      return Math.abs((first.left + last.right - bounds.left - bounds.right) / 2);
    });
    expect(offset).toBeLessThan(1);
  }
  await expect(page.getByRole('dialog').getByText('Settle invoices')).toBeVisible();
  await page.getByLabel('Search tagged tasks').fill('library');
  await expect(page.getByRole('dialog').getByText('Settle invoices')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByText('Visit library')).toBeVisible();
  await expect(page.locator('.modal-results .field-control')).toHaveCount(1);
  const result = page.getByRole('button', { name: /Visit library/ });
  await expect(result.locator('svg')).toBeVisible();
  await result.click();
  await expect(taskName).toHaveValue('Visit library');
  await taskName.fill('Discard this change');
  await button('Cancel').click();
  await expect(dialogSearch).toHaveValue('library');
  await expect(result).toBeFocused();
  await result.click();
  await expect(taskName).toHaveValue('Visit library');
  await page.keyboard.press('Escape');
  await expect(result).toBeFocused();
  await result.click();
  await expect(taskName).toHaveValue('Visit library');
  await taskName.fill('Visit downtown library');
  await button('Save changes').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden');
  await button('View 2 tasks tagged Personal').click();
  await expect(page.getByRole('button', { name: /Visit downtown library/ })).toBeVisible();
  await button('Close').click();
  await button('Edit tag Personal').click();
  await expect(button('Save changes')).toBeDisabled();
  await page.getByLabel('Tag name').fill('   ');
  await expect(button('Save changes')).toBeDisabled();
  await page.getByLabel('Tag name').fill(' Personal ');
  await expect(button('Save changes')).toBeDisabled();
  await page.getByLabel('Tag name').fill('Home');
  await button('Save changes').click();
  await button('Delete tag Finance').click();
  await button('Delete tag').click();
  await expect(button('Edit tag Finance')).toHaveCount(0);
  await page.goto('/');
  await expect(button('Filter by Home')).toHaveCount(2);
  await expect(button('Filter by Finance')).toHaveCount(0);
});
