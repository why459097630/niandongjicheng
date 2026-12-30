import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
import integration from "./playwright.integration.config";

if (!process.env.NDJC_PWA_DIR) throw new Error("Set NDJC_PWA_DIR to the ndjc-pwa checkout.");
const pwaDir = resolve(process.env.NDJC_PWA_DIR);
if (!Array.isArray(integration.webServer)) throw new Error("Expected integration web servers.");

export default defineConfig({
  ...integration,
  testMatch: "logo-chain.spec.ts",
  timeout: 120000,
  webServer: [
    ...integration.webServer,
    {
      command: "npx next dev --webpack --hostname 127.0.0.1 --port 3202",
      cwd: pwaDir,
      url: "http://127.0.0.1:3202/pwa/store_000001/manifest.webmanifest",
      reuseExistingServer: false,
      timeout: 120000,
      env: {
        NEXT_PUBLIC_APP_CLOUD_SUPABASE_URL: "http://127.0.0.1:54322",
        NEXT_PUBLIC_APP_CLOUD_SUPABASE_ANON_KEY: "fixture-cloud-anon",
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: resolve(pwaDir, "tests/fixtures/next-font-mock.cjs"),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
