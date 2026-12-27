import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests against a running app (dev: Vite on 5173 proxying the API on 8787).
 * Set E2E_BASE_URL to test another deployment.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:5173",
    viewport: { width: 1360, height: 900 },
    trace: "retain-on-failure",
  },
  reporter: [["list"]],
});
