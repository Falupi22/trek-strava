import { defineConfig, devices } from "@playwright/test";

// Browser tests for the web app against the LOCAL Docker stack.
//   docker compose up -d --build
//   npm run test:e2e                      # all browsers
//   npm run test:e2e -- --project=webkit  # one browser
// See .claude/skills/e2e-test/SKILL.md.

// Must be the same origin as CORS_ORIGIN in .env: the API redirects browsers
// there, and the session cookie is only sent to the host it was set for.
const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174";

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
  outputDir: "./test-results",
  // Signed-out page loads share one rate-limit bucket (100/min per IP, and
  // every request reaches the API through the same proxy), so keep it gentle.
  workers: 2,
  fullyParallel: true,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { outputFolder: "./playwright-report", open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "mobile-chrome", use: { ...devices["Pixel 7"] } },
    { name: "mobile-safari", use: { ...devices["iPhone 14"] } },
  ],
});
