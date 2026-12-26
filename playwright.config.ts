import { defineConfig, devices } from '@playwright/test'

const port = 4465
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 45_000,
  use: { baseURL: `http://localhost:${port}`, trace: 'retain-on-failure', actionTimeout: 8_000, ...devices['Desktop Chrome'] },
  webServer: {
    command: 'npx tsx scripts/demo.ts',
    env: { PORT: String(port) },
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
