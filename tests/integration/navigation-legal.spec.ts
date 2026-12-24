import { test, expect } from "@playwright/test";
import { fault, reset, seed, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("法律页面互相导航，统计失败不阻断浏览", async ({ page, request }) => {
  await fault(request, "POST /rest/v1/page_view_logs", 20);
  await page.goto("/privacy?utm_source=test");
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  for (const [link, heading] of [["Terms of Service", "Terms of Service"], ["Refund Policy", "Refund Policy"], ["Trust & Security", "Trust & Security"]]) {
    await page.getByRole("link", { name: link }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  expect((await state(request)).tables.page_view_logs || []).toHaveLength(0);
});

test("页面访问复用会话，下载信息页支持复制和错误展示", async ({ page, request }) => {
  await seed(request, { tables: { builds: [{ id: "legacy", run_id: "legacy-run", user_id: "owner",
    app_name: "Legacy Shop", module_name: "feature-showcase", ui_pack_name: "ui-pack-showcase-greenpink",
    plan: "free", store_id: "store_000001", status: "success", stage: "success", status_source: "local_api",
    download_url: "/download", artifact_url: "https://example.test/pwa", public_apk_url: "https://example.test/app.apk",
    created_at: new Date().toISOString(), updated_at: new Date().toISOString() }] } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => {
      (window as any).copiedLink = value;
    } }, configurable: true });
  });
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await page.getByRole("link", { name: "Terms of Service" }).click();
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toBeVisible();
  await expect.poll(async () => (await state(request)).tables.page_view_logs?.length || 0).toBeGreaterThanOrEqual(2);
  const logs = (await state(request)).tables.page_view_logs;
  expect(new Set(logs.map((x: any) => x.session_id)).size).toBe(1);
  await page.goto("/app-download/legacy-run");
  await expect(page.getByRole("heading", { name: "Legacy Shop" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download & install your app" })).toHaveAttribute("href", "https://example.test/app.apk");
  await page.getByRole("button", { name: "Copy download page link" }).click();
  await expect(page.getByRole("button", { name: "Link copied" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).copiedLink)).toContain("/app-download/legacy-run");
  expect((await request.get("/api/app-download-info")).status()).toBe(400);
  expect((await request.get("/api/dev-preview-qr-poster")).status()).toBe(404);
  await page.route("**/api/app-download-info?*", route => route.fulfill({ status: 503, json: { ok: false, error: "Download unavailable" } }));
  await page.goto("/app-download/unavailable");
  await expect(page.getByText("Download unavailable")).toBeVisible();
  await expect(page.getByRole("link", { name: "Download & install your app" })).toHaveCount(0);
});
