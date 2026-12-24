import { test, expect } from "@playwright/test";
import { reset, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("首页导航、主要入口和推广来源可用", async ({ page, request, isMobile }) => {
  await page.goto("/?utm_source=demo&utm_campaign=launch");
  await expect(page.getByRole("heading", { name: /Bookings, chat & updates/ })).toBeVisible();
  for (const [label, href] of [["Privacy Policy", "/privacy"], ["Terms of Service", "/terms"],
    ["Refund Policy", "/refund"], ["Trust & Security", "/trust"],
    ["support@thinkitdoneapp.com", "mailto:support@thinkitdoneapp.com"]]) {
    await expect(page.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  if (!isMobile) {
    await page.getByRole("button", { name: "How it works" }).click();
    await expect(page.getByRole("heading", { name: "Launch in 3 simple steps" })).toBeInViewport();
  }
  await expect.poll(async () => (await state(request)).tables.user_acquisition_logs?.length || 0).toBe(1);
  expect((await state(request)).tables.user_acquisition_logs[0]).toMatchObject({ utm_source: "demo", utm_campaign: "launch" });
  await page.getByRole("button", { name: "Enter Builder" }).first().click();
  await expect(page).toHaveURL(/\/builder/);
});

test("旧进度页展示排队、失败重试和完成跳转", async ({ page }) => {
  let stage = "queued";
  await page.route("**/api/build-status?*", route => route.fulfill({ json: {
    ok: true, stage, message: stage === "failed" ? "Build failed in fixture" : "Build status",
    failedStep: stage === "failed" ? "building_apk" : undefined,
    downloadUrl: stage === "success" ? "/api/download-pwa-package?runId=old" : "",
    queueAheadCount: 2,
  } }));
  await page.goto("/generating?runId=old");
  await expect(page.getByText("Currently in queue", { exact: true }).first()).toBeVisible();
  stage = "failed";
  await expect(page.getByText("Build failed", { exact: true }).first()).toBeVisible({ timeout: 10000 });
  stage = "success";
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page).toHaveURL(/\/result\?runId=old/, { timeout: 12000 });
});

test("停用的旧生成和结账入口拒绝创建新订单", async ({ request }) => {
  for (const endpoint of ["/api/generate", "/api/stripe/create-generate-session",
    "/api/stripe/create-renew-session", "/api/paypal/create-generate-order"]) {
    expect((await request.post(endpoint, { data: {} })).status()).toBe(410);
  }
});
