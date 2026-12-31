import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => {
  const local = mode === 'development' || mode === 'test';
  const envDir = fileURLToPath(new URL(local ? '../dev/' : './', import.meta.url));
  const env = loadEnv(mode, envDir, 'KANSODO_');
  const host = env.KANSODO_HOST || 'localhost';
  return {
    envDir,
    envPrefix: [],
    plugins: [react()],
    define: {
      'import.meta.env.KANSODO_API_URL': JSON.stringify(env.KANSODO_API_URL || '/'),
      'import.meta.env.KANSODO_AUTH_URL': JSON.stringify(
        env.KANSODO_AUTH_URL || (local ? `https://${host}:8080` : '/auth'),
      ),
      'import.meta.env.KANSODO_WEB_CLIENT_ID': JSON.stringify(
        env.KANSODO_WEB_CLIENT_ID || 'kansodo-web',
      ),
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: { '/api': { target: 'http://127.0.0.1:18000' } },
    },
    test: {
      environment: 'jsdom',
      maxWorkers: 2,
      include: ['tests/unit/**/*.test.{ts,tsx}'],
      setupFiles: ['./tests/unit/setup.ts'],
    },
  };
});
