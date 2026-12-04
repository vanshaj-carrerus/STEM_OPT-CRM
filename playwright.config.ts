import { defineConfig } from "@playwright/test";

/**
 * Browser tests (Playwright). They run against a throw-away dev server on :3100 and the scratch database
 * `dbtest_e2e_pw` seeded with SYNTHETIC data only (scripts/e2e-seed.ts) — the real database is never touched.
 * Sign-in itself (password + e-mail code) is covered by `npm run auth:smoke`; here each role gets a live session cookie.
 *
 *   npm run e2e            run everything
 *   npm run e2e -- admin   run files matching "admin"
 */
const PORT = 3100;
const DB = "dbtest_e2e_pw";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", navigationTimeout: 90_000 },
  webServer: {
    command: `node node_modules/next/dist/bin/next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    timeout: 180_000,
    reuseExistingServer: false,
    env: {
      MONGODB_DB: DB,
      MAIL_MODE: "console",
      NEXT_DIST_DIR: ".next-e2e",
      NEXT_TELEMETRY_DISABLED: "1",
      APP_URL: `http://localhost:${PORT}`,
      DOCS_DIR: ".e2e/docs",
      EMAIL_USER: "",
      EMAIL_PASS: "",
      EMAIL_PASSWORD: "",
    },
  },
});
