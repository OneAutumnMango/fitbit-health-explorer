// Browser smoke test: starts the app in demo mode and opens it in Chromium.
const os = require('os');
const path = require('path');
const { defineConfig, devices } = require('@playwright/test');

const PORT = 8137;
const url = `http://127.0.0.1:${PORT}`;

module.exports = defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  // One test opens every tab: leave room for a slow CI runner.
  timeout: 120000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: { baseURL: url },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node src/server/server.js',
    url,
    // Never test against a server that was already there.
    reuseExistingServer: false,
    // Demo mode keeps its made-up data in a temporary folder of its own, and
    // reads no credentials. DATA_DIR points away from ./data all the same.
    env: {
      DEMO: 'true', HOST: '127.0.0.1', PORT: String(PORT),
      DATA_DIR: path.join(os.tmpdir(), 'fitbit-e2e-data'),
    },
    // So that the server can remove its temporary folder.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
