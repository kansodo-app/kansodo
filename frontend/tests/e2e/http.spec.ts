import { test, expect } from '@playwright/test';

test('the gateway rejects oversized API requests with plain text', async ({ request }) => {
  const response = await request.post('/api/v1/tasks', {
    headers: { 'Content-Type': 'application/json' },
    data: '{}'.padEnd(65537),
  });
  expect(response.status()).toBe(413);
  expect(await response.text()).toBe('Request Entity Too Large');
});

test('the app origin serves API responses and enforces authentication', async ({ request }) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ status: 'ok' });
  const account = await request.get('/api/account');
  expect(account.status()).toBe(401);
  expect(account.headers()['content-type']).toContain('application/json');
});

test('frontend pages, assets, and errors carry framing restrictions', async ({ request }) => {
  const index = await request.get('/');
  const script = (await index.text()).match(/src="(\/assets\/[^"\s]+\.js)"/);
  expect(script, 'The production index must reference a built script').not.toBeNull();

  for (const [path, status] of [
    ['/', 200],
    ['/account', 200],
    ['/analytics', 200],
    [script![1], 200],
    ['/assets/sec004-missing.js', 404],
  ] as const) {
    const response = path === '/' ? index : await request.get(path);
    expect(response.status(), path).toBe(status);
    expect(response.headers()['content-security-policy'], path).toBe("frame-ancestors 'none'");
    expect(response.headers()['x-frame-options'], path).toBe('DENY');
    expect(response.headers()['x-content-type-options'], path).toBe('nosniff');
    expect(response.headers()['referrer-policy'], path).toBe('strict-origin-when-cross-origin');
  }
});

test('built JavaScript and CSS support gzip with correct caching and content types', async ({
  request,
}) => {
  const index = await request.get('/');
  const html = await index.text();
  expect(index.headers()['cache-control']).toContain('no-cache');
  for (const [extension, contentType] of [
    ['js', 'application/javascript'],
    ['css', 'text/css'],
  ]) {
    const asset = html.match(new RegExp(`(?:src|href)="(/assets/[^"\\s]+\\.${extension})"`));
    expect(asset, `Production index must reference built ${extension}`).not.toBeNull();
    const plain = await request.get(asset![1], { headers: { 'Accept-Encoding': 'identity' } });
    const compressed = await request.get(asset![1], {
      headers: { 'Accept-Encoding': 'gzip', Via: '1.1 compression-test' },
    });
    expect(plain.status()).toBe(200);
    expect(compressed.status()).toBe(200);
    expect(plain.headers()['content-encoding']).toBeUndefined();
    expect(compressed.headers()['content-encoding']).toBe('gzip');
    for (const response of [plain, compressed]) {
      expect(response.headers()['content-type']).toContain(contentType);
      expect(response.headers()['vary']).toContain('Accept-Encoding');
      expect(response.headers()['cache-control']).toContain('max-age=31536000');
      expect(response.headers()['cache-control']).toContain('immutable');
    }
    // Playwright decodes compressed bodies; both representations must match.
    expect(await compressed.body()).toEqual(await plain.body());
    const revalidated = await request.get(asset![1], {
      headers: {
        'Accept-Encoding': 'gzip',
        'If-Modified-Since': compressed.headers()['last-modified'],
      },
    });
    expect(revalidated.status()).toBe(304);
  }
});
