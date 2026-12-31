import { defineConfig } from '@playwright/test';
import { loadEnv } from 'vite';

const env = loadEnv('development', '../dev', '');
const browsers: ('chromium' | 'firefox' | 'webkit')[] = ['chromium', 'firefox'];
if (process.env.PLAYWRIGHT_WEBKIT === '1') browsers.push('webkit');

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 300_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: 'list',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || 'test-results',
  use: {
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    baseURL:
      process.env.PLAYWRIGHT_BASE_URL ||
      env.KANSODO_APP_URL ||
      `https://${env.KANSODO_HOST || 'localhost'}:5173`,
    ignoreHTTPSErrors: true,
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
  projects: [
    { name: 'http', testMatch: '**/http.spec.ts' },
    ...browsers.map((name) => ({
      testIgnore: '**/http.spec.ts',
      name,
      use: { browserName: name },
    })),
  ],
});
