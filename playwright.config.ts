import { defineConfig, devices } from '@playwright/test'
import { PREVIEW_HOST, PREVIEW_URL } from './tests/e2e/preview-address'

// Set by the global setup when WebKit runs in a container. The container has no
// network way out; "exposeNetwork" lets Playwright carry that browser's requests
// for the web server's address, and only those, over its own connection.
const webkitEndpoint = process.env.WR_WEBKIT_ENDPOINT
const webkitServer = webkitEndpoint
  ? { connectOptions: { wsEndpoint: webkitEndpoint, exposeNetwork: PREVIEW_HOST } }
  : {}

export default defineConfig({
  testDir: 'tests/e2e',
  forbidOnly: true,
  reporter: [['list'], ['./tests/e2e/require-both-engines.ts']],
  // Builds and serves the app, and runs WebKit in a container where needed.
  globalSetup: './tests/e2e/global-setup.ts',
  use: { baseURL: PREVIEW_URL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], ...webkitServer } },
  ],
})
