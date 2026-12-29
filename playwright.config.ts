import { defineConfig } from "@playwright/test";

// E2E against local builds of every portico plus the attacker site (CLAUDE.md §6).
// Uses the installed Chrome; model calls are answered by a scripted router in the test.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    channel: "chrome",
    headless: true,
    trace: "retain-on-failure",
  },
  // OP_ENV=prod tests the deployed sites, so no local server is started.
  webServer: process.env.OP_ENV === "prod" ? undefined : {
    command: "OP_TEST_APPROVERS=tests/fixtures/test-approvers.json node scripts/assemble.ts local && node scripts/serve-local.ts",
    // serve-local answers only its own host name, so readiness is checked by port.
    port: 8100,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: "ignore",
  },
});
