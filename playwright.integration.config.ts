import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
const env = {
  WEB_SUPABASE_URL: "http://127.0.0.1:54321",
  WEB_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable",
  WEB_SUPABASE_SERVICE_ROLE_KEY: "fixture-service-role",
  NEXT_PUBLIC_WEB_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_WEB_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable",
  APP_CLOUD_SUPABASE_URL: "http://127.0.0.1:54322",
  APP_CLOUD_SUPABASE_SECRET_KEY: "fixture-cloud-service",
  PWA_BASE_URL: "https://pwa.example.test",
  CLOUD_RENEWAL_PUBLIC_WEB_URL: "https://web.example.test",
  ADMIN_EMAIL_ALLOWLIST: "admin@example.test",
  GUEST_CHAT_SECRET: "fixture-only-signing-secret",
  CRON_SECRET: "fixture-cron-secret",
  API_SECRET: "fixture-api-secret",
  APP_CLOUD_SUPABASE_ANON_KEY: "fixture-cloud-anon",
  SITE_URL: "http://localhost:3201",
  ORDER_PAYLOAD_SECRET: "fixture-order-secret",
  PAYPAL_CLIENT_ID: "fixture-client",
  PAYPAL_CLIENT_SECRET: "fixture-secret",
  PAYPAL_WEBHOOK_ID: "fixture-webhook",
  PAYPAL_MODE: "sandbox",
  STRIPE_SECRET_KEY: "sk_test_fixture",
  STRIPE_WEBHOOK_SECRET: "whsec_fixture",
  GH_TOKEN: "fixture-github-token",
  GH_OWNER: "fixture-owner",
  GH_REPO: "fixture-repo",
  GH_BRANCH: "main",
  NODE_OPTIONS: "--require=" + path.resolve("tests/fixtures/provider-fetch.cjs"),
  NEXT_TELEMETRY_DISABLED: "1",
};
export default defineConfig({
  testDir: "./tests/integration", fullyParallel: false, workers: 1, timeout: 45000,
  use: { baseURL: "http://localhost:3201", launchOptions: process.env.NDJC_CHROMIUM_PATH
    ? { executablePath: process.env.NDJC_CHROMIUM_PATH } : undefined, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    { command: "node tests/fixtures/services.mjs", url: "http://127.0.0.1:54321/__fixture/state", reuseExistingServer: false, timeout: 15000 },
    { command: process.env.NDJC_INTEGRATION_DEV
      ? "npx next dev --webpack --hostname 127.0.0.1 --port 3201"
      : "npm run start -- --hostname 127.0.0.1 --port 3201", url: "http://127.0.0.1:3201", env,
      reuseExistingServer: false, timeout: 120000 },
  ],
});
