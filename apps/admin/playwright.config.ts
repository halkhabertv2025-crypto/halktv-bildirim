import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './test/e2e',
  fullyParallel: false,
  retries: 0,
  reporter: 'line',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:3000/login',
    reuseExistingServer: true,
    timeout: 120_000,
    env: {
      NODE_ENV: 'development',
      NEXT_PUBLIC_API_BASE_URL: 'http://localhost:3000/api/v1',
      NEXT_PUBLIC_APP_NAME: 'Pulse E2E',
      NEXT_PUBLIC_ENVIRONMENT: 'development',
    },
  },
});
