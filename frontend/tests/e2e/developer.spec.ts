import { randomUUID } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';
import { deleteTestAccount, inbox, registerAccount } from './helpers/email';

test('manage personal tokens and use the versioned API', async ({ page, request }) => {
  const password = 'Dev-' + randomUUID() + '!';
  const email = randomUUID() + '@example.com';
  await registerAccount(page, email, password);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  const actions = page.getByLabel(/^Actions for /);
  async function tokenAction(name: string) {
    await actions.click();
    await button(name).click();
  }
  async function expectHintSpacing(control: Locator, hint: Locator) {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const field = (await control.boundingBox())!;
      const gap = (await hint.boundingBox())!.y - field.y - field.height;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(8);
    }
  }
  const read = async (secret: string) =>
    (
      await request.get('/api/v1/tasks', { headers: { Authorization: 'Bearer ' + secret } })
    ).status();
  try {
    await page.goto('/account');
    await page.route('**/api/account/tokens/usage', (route) => route.fulfill({ status: 503 }), {
      times: 1,
    });
    await button('Developer').click();
    await expect(page.getByText("We couldn't load developer settings.")).toBeVisible();
    await expect(button('Generate new token')).toBeVisible();
    await expect(page.getByRole('button', { name: /retry/i })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText("We couldn't load developer settings.")).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'API documentation' })).toHaveAttribute(
      'href',
      /\/api\/v1\/redoc$/,
    );
    await button('Generate new token').click();
    const permission = dialog.getByLabel('Permission');
    await expect(permission).toHaveValue('read');
    await expectHintSpacing(permission, dialog.getByText(/^View tasks, workspaces/));
    await expect(dialog.getByLabel('Expiration')).toHaveValue('90');
    await dialog.getByLabel('Token name').fill('Test integration');
    await dialog.getByRole('button', { name: 'Generate new token' }).click();
    const secret = await dialog.locator('code').innerText();
    await expect(button('Copy token')).toBeFocused();
    await button('Done').click();
    await expect(page.getByText(secret)).toHaveCount(0);
    expect(await read(secret)).toBe(200);
    await page.reload();
    await button('Developer').click();
    await expect(page.getByText(secret)).toHaveCount(0);
    await expect(page.locator('.token-meta code')).toHaveText(`••••${secret.slice(-4)}`);
    await expect(page.getByText('999 remaining across all tokens')).toBeVisible();
    const lastIP = page.locator('.token-last-ip code');
    await expect(lastIP).toHaveText(/^[0-9a-f:.]+$/i);
    const ip = await lastIP.innerText();
    const dates = page.locator('.token-dates');
    await expect(dates.locator('time')).toHaveCount(3);
    await expect(dates).toHaveCSS('display', 'grid');
    await actions.click();
    await page.keyboard.press('Tab');
    await expect(button('View activity')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    await expect(button('Edit')).toBeHidden();
    await expect(page.locator('.token-heading .token-badge')).toHaveCount(0);
    await expect(dates.locator('dt').last()).toHaveText('Expires');
    await tokenAction('View activity');
    const tokenFilter = page.getByLabel('Filter by token');
    await expect(tokenFilter.locator('option:checked')).toHaveText('Test integration');
    await expect(page.locator('.token-activity code')).toHaveText('GET /api/v1/tasks');
    await expect(page.getByText('API base path /api/v1')).toHaveCount(0);
    await expect(page.getByTitle('Server response time')).toHaveText(/^<?[0-9]+ ms$/);
    await page.getByLabel('Filter by method').selectOption('POST');
    await expect(page.getByText('No requests match these filters.')).toBeVisible();
    await page.getByLabel('Filter by method').selectOption('');
    await page.getByLabel('Filter by status').selectOption('4');
    await expect(page.getByText('No requests match these filters.')).toBeVisible();
    await page.getByLabel('Filter by status').selectOption('2');
    await tokenFilter.selectOption('');
    await button('Usage').click();
    await expect(page.locator('.usage-stats dd').first()).toHaveText('1');
    await expect(button('30 days')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.usage-errors dd')).toHaveText(['100.00%', '0.00%', '0']);
    await page.getByRole('group', { name: /API error rate/ }).press('End');
    await expect(page.getByRole('tooltip')).toContainText('Error rate 0.00%');
    await expect(page.locator('.usage-response dd')).toHaveCount(3);
    await expect(page.locator('.usage-ranking code')).toHaveText('GET /api/v1/tasks');
    await expect(page.getByText('API base path /api/v1')).toHaveCount(0);
    await expect(page.locator('.usage-ranking').last()).toContainText('Test integration');
    await button('7 days').click();
    await page.getByRole('group', { name: /API response time/ }).press('End');
    await expect(page.getByRole('tooltip')).toContainText(/P95 \d+ ms/);
    await button('24 hours').click();
    await expect(page.getByText('Hourly average')).toBeVisible();
    await button('30 days').click();
    await page.getByRole('group', { name: /Daily API requests/ }).press('End');
    await expect(page.getByRole('tooltip')).toContainText('Requests 1');
    await button('Activity').click();
    await expect(page.getByText('HTTP 200')).toBeVisible();
    await expect(button('Notifications')).toHaveCount(0);
    await button('Tokens').click();
    await tokenAction('Edit');
    await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await dialog.getByLabel('Token name').fill('Renamed integration');
    await dialog.getByLabel('Permission').selectOption('full');
    await expect(dialog.getByText(/can also create, edit and delete workspaces/)).toBeVisible();
    await dialog.getByLabel('Workspace access').selectOption('selected');
    await expect(dialog.getByText(/cannot manage workspaces or tags/)).toBeVisible();
    const prompt = dialog.getByText('Choose at least one workspace.');
    await expect(prompt).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      (await dialog.locator('.token-scope label').first().boundingBox())!.height,
    ).toBeGreaterThanOrEqual(44);
    await dialog.getByLabel('Personal').check();
    await expect(prompt).toHaveCount(0);
    await expect(dialog.getByText('1 workspace selected')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await dialog.getByLabel('Permission').selectOption('write');
    await expect(dialog.getByLabel('Personal')).toBeChecked();
    await dialog.getByRole('switch', { name: 'Limit access by IP address' }).click();
    const allowed = dialog.getByLabel('Allowed IP addresses and networks');
    await expect(allowed).toHaveJSProperty('tagName', 'TEXTAREA');
    await allowed.fill('192.0.2.18\n198.51.100.0/28');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Renamed integration')).toBeVisible();
    const allowlist = page.locator('.token-allowlist summary');
    await expect(allowlist).toContainText('IP allowlist 2');
    await page.setViewportSize({ width: 680, height: 700 });
    expect((await allowlist.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.setViewportSize({ width: 1280, height: 900 });
    await allowlist.locator('b').hover();
    await expect(allowlist.getByText('IP allowlist', { exact: true })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(allowlist.locator('.token-allowlist-label')).toHaveCSS(
      'text-decoration-line',
      'none',
    );
    await expect(allowlist.locator('b')).toHaveCSS('text-decoration-line', 'none');
    const addresses = page.locator('.token-allowlist div code');
    await expect(addresses.first()).toBeHidden();
    await allowlist.click();
    await expect(addresses.first()).toBeVisible();
    await expect(addresses).toHaveText(['192.0.2.18', '198.51.100.0/28']);
    await allowlist.click();
    await expect(addresses.first()).toBeHidden();
    expect(await read(secret)).toBe(403);
    const denied = await request.get('/api/v1/tasks', {
      headers: { Authorization: 'Bearer ' + secret, 'X-Forwarded-For': '192.0.2.18' },
    });
    expect(denied.status()).toBe(403);
    await tokenAction('Edit');
    await expect(dialog.getByLabel('Permission')).toHaveValue('write');
    await expect(allowed).toHaveValue('192.0.2.18\n198.51.100.0/28');
    await allowed.fill(ip);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await read(secret)).toBe(200);
    await tokenAction('Regenerate');
    await dialog.getByLabel('Expiration').selectOption('custom');
    const date = dialog.getByLabel('Expiration date', { exact: true });
    await expectHintSpacing(
      date,
      dialog.getByText('Expires at the end of the selected day in UTC.'),
    );
    await expect(button('Regenerate token')).toBeDisabled();
    await expect(date).toHaveJSProperty('validationMessage', 'Choose the expiration date.');
    await date.fill('2000-01-01');
    await expect(button('Regenerate token')).toBeDisabled();
    await date.fill('2099-12-31');
    await date.blur();
    await button('Regenerate token').click();
    const next = await dialog.locator('code').innerText();
    await button('Done').click();
    expect(await read(secret)).toBe(401);
    expect(await read(next)).toBe(200);
    await page.setViewportSize({ width: 375, height: 850 });
    await expect(dates).toHaveCSS('display', 'block');
    const menu = (await actions.boundingBox())!;
    expect(Math.min(menu.width, menu.height)).toBeGreaterThanOrEqual(44);
    await actions.click();
    for (const name of ['View activity', 'Edit', 'Regenerate', 'Revoke']) {
      await expect(button(name)).toHaveCSS('font-size', '16px');
      expect((await button(name).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await tokenAction('Revoke');
    await button('Revoke token').click();
    await expect(page.getByText('0 of 10 tokens')).toBeVisible();
    expect(await read(next)).toBe(401);
    await button('Generate new token').click();
    await dialog.getByLabel('Token name').fill('Permanent integration');
    await dialog.getByLabel('Expiration').selectOption('never');
    await dialog.getByRole('button', { name: 'Generate new token' }).click();
    const permanent = await dialog.locator('code').innerText();
    await button('Done').click();
    await expect(page.locator('.token-heading .token-badge')).toHaveCount(0);
    await expect(page.locator('.token-dates dd')).toHaveText([/.+/, 'Never', 'Never']);
    await expect(allowlist).toHaveCount(0);
    await expect(button('Revoke all tokens')).toHaveCount(0);
    await tokenAction('Revoke');
    await button('Cancel').click();
    const filter = page.getByRole('combobox', { name: 'Filter by token' });
    const history = page.locator('.account-sessions li');
    await button('Activity').click();
    await expect(filter).toHaveValue('');
    await page.getByLabel('Filter by status').selectOption('');
    await filter.selectOption({ label: 'Permanent integration' });
    const emptyActivity = page.getByText('No recent requests for this token.');
    await expect(emptyActivity).toBeVisible();
    await expect(emptyActivity).toHaveCSS('border-top-width', '1px');
    expect(await read(permanent)).toBe(200);
    await button('Tokens').click();
    await button('Activity').click();
    await expect(history).toHaveCount(1);
    await expect(history).toContainText('Permanent integration');
    await expect(history.getByText('Revoked')).toHaveCount(0);
    await filter.selectOption({ label: 'Revoked · Renamed integration' });
    async function checkRevokedAlignment(badge: Locator) {
      await expect(badge).toBeVisible();
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 850 });
        const { wrapped, offset } = await badge.evaluate((element) => {
          const name = element.previousElementSibling!.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          const wrapped = rect.top >= name.bottom;
          const offset = wrapped
            ? rect.left - name.left
            : (rect.top + rect.bottom - name.top - name.bottom) / 2;
          return { wrapped, offset };
        });
        if (width === 1280) expect(wrapped).toBe(false);
        expect(Math.abs(offset)).toBeLessThan(1);
      }
    }
    const revoked = history.filter({ hasText: 'Test integration' }).getByText('Revoked');
    await checkRevokedAlignment(revoked);
    const badgeWidth = (await revoked.boundingBox())!.width;
    await expect(history.filter({ hasText: 'Test integration' })).toHaveCount(1);
    await expect(history.filter({ hasText: 'Permanent integration' })).toHaveCount(0);
    await filter.selectOption({ label: 'All tokens' });
    await expect(history.filter({ hasText: 'Permanent integration' })).toHaveCount(1);
    const pages = page.getByRole('navigation', { name: 'Activity pages' });
    await expect(pages).toHaveCount(0);
    await button('Tokens').click();
    for (let i = 0; i < 25; i++) expect(await read(permanent)).toBe(200);
    await button('Activity').click();
    await expect(history).toHaveCount(25);
    await expect(pages).toContainText('Page 1 of 2');
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 850 });
      const inset = await pages.evaluate((footer) => {
        const card = footer.closest('.account-card')!.getBoundingClientRect();
        const rect = footer.getBoundingClientRect();
        return [rect.left - card.left, card.right - rect.right, card.bottom - rect.bottom];
      });
      // The card's one-pixel border surrounds the footer.
      expect(inset).toEqual([1, 1, 1]);
    }
    await pages.getByRole('button', { name: 'Next' }).click();
    await expect(pages).toContainText('Page 2 of 2');
    await expect(history.filter({ hasText: 'Test integration' })).toHaveCount(1);
    await filter.selectOption({ label: 'Permanent integration' });
    await expect(pages).toContainText('Page 1 of 2');
    await expect(history).toHaveCount(25);
    await pages.getByRole('button', { name: 'Last page' }).click();
    await expect(history).toHaveCount(1);
    await expect(history).toContainText('Permanent integration');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await button('Tokens').click();
    await button('Usage').click();
    const usageFilter = page.getByLabel('Filter usage by token');
    const rankings = page.locator('.usage-ranking li');
    const usageBadge = rankings.filter({ hasText: 'Renamed integration' }).getByText('Revoked');
    await checkRevokedAlignment(usageBadge);
    expect((await usageBadge.boundingBox())!.width).toBeCloseTo(badgeWidth, 0);
    await expect(
      rankings.filter({ hasText: 'Permanent integration' }).getByText('Revoked'),
    ).toHaveCount(0);
    await usageFilter.selectOption({ label: 'Revoked · Renamed integration' });
    await expect(page.locator('.usage-errors dd')).toHaveText(['60.00%', '40.00%', '2']);
    await usageFilter.selectOption({ label: 'Permanent integration' });
    await expect(page.locator('.usage-errors dd')).toHaveText(['100.00%', '0.00%', '0']);
    await expect(page.locator('.usage-stats dd').first()).toHaveText('26');
    await expect(page.getByText('Top tokens')).toHaveCount(0);
    await expect(page.getByText('Top endpoints')).toBeVisible();
    const charts = page.locator('.usage-trend');
    await expect(charts).toHaveCount(3);
    for (const chart of await charts.all()) {
      await chart.locator('.trend-frame').press('Home');
      const first = (await chart.locator('.trend-dates span').first().boundingBox())!;
      const point = (await chart.locator('.trend-point').boundingBox())!;
      expect(Math.abs(first.x + first.width / 2 - point.x)).toBeLessThan(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await button('Tokens').click();
    // Reuse the name of the revoked token, whose history remains available.
    await tokenAction('Edit');
    await dialog.getByLabel('Token name').fill('Renamed integration');
    await button('Save changes').click();
    await expect(page.getByText('Renamed integration', { exact: true })).toBeVisible();
    for (const tab of ['Activity', 'Usage']) {
      await button(tab).click();
      const options = page.getByLabel(/Filter (usage )?by token/).locator('option');
      await expect(options).toHaveCount(3);
      const labels = await options.allTextContents();
      expect(labels[1]).toBe(`••••${permanent.slice(-4)} · Renamed integration`);
      expect(labels[2]).toMatch(/^Revoked · ID .+ · Renamed integration$/);
    }
    await button('Tokens').click();
    await tokenAction('Revoke');
    await page.route('**/api/account/tokens', (route) => route.fulfill({ status: 503 }), {
      times: 1,
    });
    await button('Revoke token').click();
    await expect(page.getByText("We couldn't load developer settings.")).toBeVisible();
    await expect(page.getByText('0 of 10 tokens')).toBeVisible();
    expect(await read(permanent)).toBe(401);
    expect(await inbox(request, email)).toHaveLength(0);
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
    await deleteTestAccount(page, password);
  }
});

test('verify identity before issuing a permanent personal token', async ({ page }) => {
  const password = 'Dev-' + randomUUID() + '!';
  const email = randomUUID() + '@example.com';
  const authOrigin = await registerAccount(page, email, password);
  const dialog = page.getByRole('dialog');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const generate = dialog.getByRole('button', { name: 'Generate new token' });
  try {
    await page.goto('/account');
    await button('Developer').click();
    await button('Generate new token').click();
    await dialog.getByLabel('Token name').fill('Morning report');
    await dialog.getByLabel('Expiration').selectOption('never');

    // Simulate expiry between displaying the form and submitting it without waiting five minutes.
    await page.route(
      '**/api/account/tokens',
      (route) =>
        route.fulfill({
          status: 403,
          json: { detail: { code: 'reauthentication_required' } },
        }),
      { times: 1 },
    );
    await generate.click();
    await button('Verify identity').click();
    await expect(button('Confirm identity')).toBeVisible();
    expect(new URL(page.url()).origin).toBe(authOrigin);
    await expect(page.locator('#kc-attempted-username')).toHaveCount(0);
    await page.getByRole('link', { name: 'Back to Kansodo' }).click();
    await expect(button('Verify identity')).toBeVisible();
    await expect(dialog.getByLabel('Token name')).toHaveValue('Morning report');
    await button('Verify identity').click();
    await page.locator('#password').fill(password);
    await button('Confirm identity').click();
    await expect(dialog.getByText('Identity verified')).toBeVisible();
    await expect(dialog.getByLabel('Expiration')).toHaveValue('never');
    await expect(dialog.getByLabel('Token name')).toHaveValue('Morning report');
    await expect(page.locator('.token-card')).toHaveCount(0);
    await generate.click();
    await button('Done').click();
    await expect(page.locator('.token-card')).toHaveCount(1);
    await button('Generate new token').click();
    await expect(generate).toBeVisible();
    await button('Cancel').click();
  } finally {
    await deleteTestAccount(page, password);
  }
});
