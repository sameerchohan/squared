import { defineConfig, devices } from "@playwright/test";

// End-to-end tests against the real app and a real database. They exist for
// the bugs unit tests can't see: a dialog that opens off-screen once the page
// is scrolled, a control that only works with a mouse, a dark-theme colour
// that vanishes. Every project runs every test, so each flow is checked on a
// 375px phone and a desktop, in light and dark.
//
// E2E_BASE_URL points at a running server; without it, one is built and
// started here against DATABASE_URL (CI does this with its Postgres service).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3100";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "phone-light", use: { ...devices["iPhone 13"], viewport: { width: 375, height: 740 }, colorScheme: "light", browserName: "chromium" } },
    { name: "phone-dark", use: { ...devices["iPhone 13"], viewport: { width: 375, height: 740 }, colorScheme: "dark", browserName: "chromium" } },
    { name: "desktop-light", use: { viewport: { width: 1280, height: 800 }, colorScheme: "light" } },
    { name: "desktop-dark", use: { viewport: { width: 1280, height: 800 }, colorScheme: "dark" } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run start -- -p 3100",
        url: `${baseURL}/api/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
