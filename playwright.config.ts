import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: true,
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:3200",
    launchOptions: process.env.NDJC_CHROMIUM_PATH ? { executablePath: process.env.NDJC_CHROMIUM_PATH } : undefined,
    trace: "retain-on-failure"
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } }
  ],
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3200",
    url: "http://127.0.0.1:3200",
    timeout: 120000,
    reuseExistingServer: false,
    env: {
      WEB_SUPABASE_URL: "http://127.0.0.1:54321",
      WEB_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
      NEXT_PUBLIC_WEB_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_WEB_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
      NEXT_TELEMETRY_DISABLED: "1"
    }
  }
});
