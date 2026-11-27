import { defineConfig, devices } from "@playwright/test";

/**
 * Browser E2E tests against a running app (default http://localhost:3000).
 *   npm run build && npm start   (with DATABASE_URL pointing at a dev database)
 *   npm run test:e2e
 * PLAYWRIGHT_CHROMIUM_PATH lets you reuse an already-installed Chromium instead of downloading one.
 */
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", trace: "off", launchOptions: { executablePath } },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], launchOptions: { executablePath } } },
    { name: "mobile", use: { ...devices["Pixel 7"], launchOptions: { executablePath } } },
  ],
});
