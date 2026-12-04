import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', workers: 1, timeout: 60000, retries: 0,
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined, baseURL: 'http://127.0.0.1:4173', trace: { mode: 'retain-on-failure', screenshots: false } },
  webServer: { command: 'node scripts/e2e-server.js', url: 'http://127.0.0.1:4173/api/health', reuseExistingServer: false, timeout: 60000 }
});
