import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/setup.ts',
  globalTimeout: 180_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:3100', viewport: { width: 1280, height: 900 }, launchOptions: { executablePath: process.env.E2E_CHROMIUM } },
});
