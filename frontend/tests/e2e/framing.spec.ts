import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { test, expect } from '@playwright/test';

// Document framing protection must work before application or SSO code runs.
test.use({ javaScriptEnabled: false });

test('browser blocks cross-origin embedding before the app renders', async ({ page, baseURL }) => {
  const target = new URL('/account', baseURL).href;
  // Positive control: the same application document loads as a top-level page.
  const response = await page.goto(target);
  expect(response?.status()).toBe(200);
  await expect(page.locator('#root')).toBeAttached();

  const messages: string[] = [];
  const appAssets: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === new URL(target).origin && url.pathname.startsWith('/assets/')) {
      appAssets.push(request.url());
    }
  });
  const parent = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<!doctype html><html><body>
      <h1>Embedding test</h1>
      <iframe title="Embedded Kansodo" src="${target}"></iframe>
    </body></html>`);
  });
  const connections = new Set<Socket>();
  parent.on('connection', (connection) => {
    connections.add(connection);
    connection.on('close', () => connections.delete(connection));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      parent.once('error', reject);
      parent.listen(0, '127.0.0.1', resolve);
    });
    const address = parent.address();
    if (!address || typeof address === 'string') throw new Error('No embedding server address');
    const origin = `http://127.0.0.1:${address.port}`;
    expect(new URL(target).origin).not.toBe(origin);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Embedding test' })).toBeVisible();
    await expect
      .poll(() => messages.some((message) => /frame-ancestors|X-Frame-Options/i.test(message)), {
        message: 'Browser must report that the framing policy blocked the document',
      })
      .toBe(true);
    // Blocked frames may have no document or browsing context to inspect.
    // No application assets should load once the browser rejects the document.
    expect(appAssets).toEqual([]);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      parent.close((error) => (error ? reject(error) : resolve()));
    });
    // Browsers may leave speculative connections open without sending a request.
    connections.forEach((connection) => connection.destroy());
    await closed;
  }
});
