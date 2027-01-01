import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const operationCount = 22;

test('API response labels and JSON samples have sufficient contrast', async ({ page }) => {
  await page.goto('/api/v1/redoc#operation/create_task');
  await expect(page.locator('.permission-badge')).toHaveCount(operationCount);
  await expect(page.locator('.redoc-json .token.number:visible').first()).toBeVisible();
  await expect(page.locator('.redoc-json .token.boolean:visible').first()).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(violations.flatMap((rule) => rule.nodes.map((node) => node.target))).toEqual([]);
});

test('API guides remember the selected language across guides and reloads', async ({ page }) => {
  await page.goto('/api/v1/redoc');
  const guides = page.locator('.guide-samples:has(button[aria-pressed])');
  await expect(guides).toHaveCount(5);
  const quickStart = page.locator('[data-section-id$="/Quick-start"] pre');
  await expect(quickStart).toContainText(new URL('/api/v1', page.url()).href);
  await expect(page.locator('#docs')).not.toContainText('kansodo.example');
  const filters = page.locator('[data-section-id$="/Filtering-and-pagination"]');
  await expect(filters).toContainText('status=open');
  await expect(filters).toContainText('open_count');
  await expect(filters).toContainText('including paused tasks');
  await expect(filters).toContainText('page_size defaults to 25');
  for (const id of ['list_tasks', 'list_tagged_tasks', 'list_task_history']) {
    await expect(filters.locator(`a[href="#operation/${id}"]`)).toHaveCount(1);
    await expect(page.locator(`[id="operation/${id}"]`)).toHaveCount(1);
  }

  await guides.nth(1).getByRole('button', { name: 'JavaScript' }).click();
  await expect(guides.locator('pre:visible .language-javascript')).toHaveCount(5);
  await page.reload();
  await expect(guides.locator('pre:visible .language-javascript')).toHaveCount(5);
  await guides.last().getByRole('button', { name: 'Python' }).click();
  await expect(guides.locator('pre:visible .language-python')).toHaveCount(5);

  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(quickStart).toHaveCSS('white-space', 'pre');
  }
});

test('optional filters show choices and optional body fields stay optional', async ({ page }) => {
  await page.goto('/api/v1/redoc#operation/list_tasks');
  const list = page.locator('[data-section-id$="/operation/list_tasks"]');
  await expect(list).toContainText('"today" "tomorrow" "week" "month" "none" "custom"');
  const create = page.locator('[data-section-id$="/operation/create_task"]');
  const reminder = create.getByRole('row', { name: /^expand reminder / }).first();
  await expect(reminder).toContainText('integer or AllDayReminder (object) or null');
  await expect(reminder).not.toContainText('required');
});

test('the sidebar uses the app font and consistent navigation styles', async ({ page }) => {
  await page.goto('/api/v1/redoc#operation/create_task');
  const menu = page.locator('.menu-content');
  const item = (id: string) => menu.locator(`[data-item-id="${id}"] > label`);
  const parent = item('tag/Tasks').locator('span');
  const endpoint = item('tag/Tasks/operation/create_task');
  await expect(endpoint).toBeVisible();
  const loaded = await page.evaluate(async () => {
    const fonts = await document.fonts.load('600 14px "DM Sans"', 'Tasks');
    return fonts.some((font) => font.status === 'loaded');
  });
  expect(loaded).toBe(true);
  for (const label of [parent, endpoint.locator('span').last(), menu.locator('input')]) {
    await expect(label).toHaveCSS('font-family', /DM Sans/);
    await expect(label).toHaveCSS('font-size', '14px');
    await expect(label).toHaveCSS('line-height', '20px');
  }
  await expect(parent).toHaveCSS('font-weight', '600');
  await expect(endpoint.locator('span').last()).toHaveCSS('font-weight', '400');
  const group = item('group/API-reference').locator('span');
  await expect(group).toHaveCSS('font-size', '12px');
  await expect(group).toHaveCSS('font-weight', '600');
  const badge = endpoint.locator('.operation-type');
  await expect(badge).toHaveCSS('font-size', '9px');
  await expect(badge).toHaveCSS('font-weight', '700');
  await expect(badge).toHaveCSS('font-family', /DM Sans/);
});

test('mobile guide links stay aligned after language samples are hidden', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 790 });
  for (const guide of ['Activity-reports', 'Email-reminders', 'Recurrence-cookbook']) {
    // Force a fresh render instead of navigating within the current document.
    await page.goto('about:blank');
    await page.goto('/api/v1/redoc#section/Guides/' + guide);
    await expect(page.locator('.permission-badge')).toHaveCount(operationCount);
    const heading = page.locator(`[data-section-id="section/Guides/${guide}"] h2`);
    const bottom = await page.locator('header').evaluate((el) => el.getBoundingClientRect().bottom);
    await expect
      .poll(() => heading.evaluate((el) => el.getBoundingClientRect().top))
      .toBeGreaterThanOrEqual(bottom);
    await expect(heading).toBeInViewport();
  }
});

test('mobile permission links and keyboard navigation keep destination headings visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/api/v1/redoc#section/Getting-started/Permission-matrix');
  const toggle = page.getByRole('button', { name: 'Toggle API navigation' });
  const menu = page.locator('.menu-content');
  const header = page.locator('header');
  await expect(toggle).toBeVisible();
  const top = (selector: string) =>
    page.locator(selector).evaluate((el) => el.getBoundingClientRect().top);
  const bottom = await header.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await toggle.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    bottom,
  );
  const heading = '[data-section-id$="/Permission-matrix"] h2';
  await expect(page.locator(heading)).toBeInViewport();
  expect(await top(heading)).toBeGreaterThanOrEqual(bottom);

  await toggle.press('Enter');
  await expect(menu).toBeVisible();
  await expect.poll(() => top('.menu-content')).toBeGreaterThanOrEqual(bottom);
  await menu.getByText('API limits', { exact: true }).click();
  await expect(menu).toBeHidden();
  const limits = '[data-section-id$="/API-limits"] h2';
  await expect(page.locator(limits)).toBeInViewport();
  expect(await top(limits)).toBeGreaterThanOrEqual(bottom);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  await test.step('each operation has a distinct permission link and a destination', async () => {
    const restricted = page.locator('.permission-badge').filter({ hasText: 'All workspaces' });
    await expect(restricted).toHaveCount(6);
    const links = page.locator('[data-section-id$="/Permission-matrix"] td a');
    await expect(links).toHaveCount(operationCount);
    const targets = await links.evaluateAll((items) =>
      items.map((item) => document.getElementById(item.getAttribute('href')!.slice(1))?.id),
    );
    for (const target of targets) expect(target).toMatch(/^operation\//);
    expect(new Set(targets).size).toBe(operationCount);
    await links.getByText('POST /workspaces', { exact: true }).click();
    await expect(page.locator('[id="operation/create_workspace"] h2')).toBeInViewport();
  });

  await toggle.press('Enter');
  await expect(menu).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(toggle).toBeHidden();
  await expect(menu).toHaveCSS('top', '0px');
  await expect(page.locator('.api-content')).toHaveJSProperty('inert', false);
});

test('laptop samples fit their columns and schema labels stay concise', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/api/v1/redoc#operation/update_task');
  await expect(page.locator('.permission-badge')).toHaveCount(operationCount);
  const operation = page.locator('[data-section-id$="/operation/update_task"]');
  await expect(operation).not.toContainText('Workspace Id');
  await expect(operation.locator('p code').filter({ hasText: 'scope' }).first()).toBeVisible();
  const samples = page.locator('#docs pre:visible');
  await expect(samples.first()).toBeVisible();
  await expect
    .poll(() =>
      samples.evaluateAll(
        (blocks) =>
          blocks.length > 0 && blocks.every((block) => block.scrollWidth <= block.clientWidth + 1),
      ),
    )
    .toBe(true);
});
