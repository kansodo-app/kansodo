import { randomUUID } from 'node:crypto';
import { expect, test as base, type APIRequestContext, type Page } from '@playwright/test';

const mailpitUrl = process.env.PLAYWRIGHT_MAILPIT_URL || 'http://127.0.0.1:8025';

// Keep teardown separate so Playwright reports both workflow and cleanup failures.
// Register on demand so tests can set the viewport and routing before navigation.
export const test = base.extend<{ register: (prefix: string) => Promise<string> }>({
  register: async ({ page }, use) => {
    let password: string | undefined;
    await use(async (prefix) => {
      const email = `${prefix}-${randomUUID()}@example.com`;
      const secret = `Test-${randomUUID()}!`;
      await registerAccount(page, email, secret);
      password = secret;
      return email;
    });
    if (password) await deleteTestAccount(page, password);
  },
});

export async function registerAccount(page: Page, email: string, password: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create your account' }).click();
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#password-confirm').fill(password);
  await expect(page.locator('#firstName')).toBeHidden();
  await expect(page.locator('#lastName')).toBeHidden();
  await page.locator('input[type=submit]').click();

  await expect(page.locator('body')).toHaveAttribute('data-page-id', 'login-login-verify-email');
  const authOrigin = new URL(page.url()).origin;
  await followEmailLink(page, email, authOrigin, /verify/i);
  return authOrigin;
}

export async function confirmEmailChange(page: Page, email: string, authOrigin: string) {
  await followEmailLink(page, email, authOrigin, /confirm your new email/i);
  await expect(
    page.getByText(`Your email has been updated to ${email}.`, { exact: true }),
  ).toBeVisible();
}

export async function inbox(api: APIRequestContext, email: string) {
  const response = await api.get(`${mailpitUrl}/api/v1/search`, {
    params: { query: `to:${email}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).messages as { ID: string; Subject: string }[];
}

export async function readEmail(
  page: Page,
  email: string,
  subject: RegExp,
  options: { timeout: number; intervals?: number[] } = { timeout: 15_000 },
) {
  const api = page.context().request;
  let matches: { ID: string }[] = [];
  await expect
    .poll(
      async () => {
        matches = (await inbox(api, email)).filter((m) => subject.test(m.Subject));
        return matches.length;
      },
      { ...options, message: `Mailpit receives one email matching ${subject}` },
    )
    .toBe(1);
  const id = matches[0].ID;
  expect(id).toBeTruthy();
  try {
    const response = await api.get(`${mailpitUrl}/api/v1/message/${id}`);
    expect(response.ok()).toBe(true);
    return (await response.json()) as { HTML: string; Text: string };
  } finally {
    const response = await api.delete(`${mailpitUrl}/api/v1/messages`, { data: { IDs: [id] } });
    expect(response.ok()).toBe(true);
  }
}

async function followEmailLink(page: Page, email: string, authOrigin: string, subject: RegExp) {
  const message = await readEmail(page, email, subject);
  const link = [...message.HTML.matchAll(/href="([^"]+)"/g)]
    .map((match) => match[1].replaceAll('&amp;', '&'))
    .find((href) => href.includes('/login-actions/'));
  expect(link).toBeTruthy();
  expect(new URL(link!).origin).toBe(authOrigin);
  await page.goto(link!);
}

export async function deleteTestAccount(page: Page, password: string) {
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Your account', exact: true })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Account settings' })
    .getByRole('button', { name: 'Data', exact: true })
    .click();
  await expect(page.getByText(/^Loading your/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete account', exact: true }).click();
  await page.getByLabel('Current password', { exact: true }).fill(password);
  await page.getByLabel('Type DELETE to confirm').fill('DELETE');
  await page.getByRole('button', { name: 'Permanently delete account' }).click();
  await expect(page.getByRole('button', { name: 'Create your account' })).toBeVisible();
}
