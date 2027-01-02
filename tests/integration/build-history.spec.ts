import { test, expect } from "@playwright/test";
import JSZip from "jszip";
import { ids, reset, seed, signIn, state, fault } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));
test("生成结果下载包含正确文件且其他账户不能读取", async ({ context, request }) => {
  await signIn(context, "alice");
  const created = await context.request.post("/api/start-build", {
    data: { appName: "Alice Shop", adminName: "alice@example.test", adminPassword: "password123" } });
  expect(created.status()).toBe(200);
  const { runId } = await created.json();
  const status = await context.request.get("/api/build-status?runId=" + runId);
  expect(await status.json()).toMatchObject({ ok: true, stage: "success", storeId: "store_000001" });
  const redirect = await context.request.get("/api/build-status?runId=" + runId + "&download=1", { maxRedirects: 0 });
  expect(redirect.status()).toBe(302);
  const packageResponse = await context.request.get(redirect.headers().location);
  expect(packageResponse.status()).toBe(200);
  const zip = await JSZip.loadAsync(await packageResponse.body());
  expect(zip.file("START-HERE.txt")).toBeTruthy();
  expect(await zip.file("START-HERE.txt")!.async("string")).toContain("https://pwa.example.test/pwa/store_000001");
  const startGuide = await zip.file("START-HERE.txt")!.async("string");
  const readme = await zip.file("README.txt")!.async("string");
  const cloudGuide = await zip.file("CLOUD-SERVICE.txt")!.async("string");
  for (const guide of [startGuide, readme]) {
    expect(guide).toContain("admin entry button on the left side of the search box");
    expect(guide).not.toContain("admin entry button on the right side of the search box");
  }
  expect(readme).toContain("support@thinkitdoneapp.com");
  expect(cloudGuide).toContain("support@thinkitdoneapp.com");
  expect(Object.keys(zip.files).some(x => /qr.*\.png$/i.test(x))).toBeTruthy();
  await context.clearCookies();
  await signIn(context, "bob");
  for (const path of ["/api/build-status", "/api/download-pwa-package", "/api/download-artifact"]) {
    expect((await context.request.get(path + "?runId=" + runId, { maxRedirects: 0 })).status()).toBe(404);
  }
  expect((await context.request.get("/api/build-status?runId=missing")).status()).toBe(404);
  expect((await state(request)).tables.user_operation_logs.some((x: any) => x.event_name === "download_clicked")).toBeTruthy();
});

test("历史列表仅显示本人并支持分页和续费入口", async ({ page, context, request }) => {
  const now = Date.now();
  const builds = Array.from({ length: 12 }, (_, i) => ({
    id: "build-"+i, user_id: String(ids.alice), run_id: "run-"+i, app_name: "Shop "+i,
    module_name: "feature-showcase", ui_pack_name: "ui-pack-showcase-greenpink", plan: "free",
    store_id: "store_"+String(i).padStart(6,"0"), status: "success", stage: "success",
    download_url: "/api/download-pwa-package?runId=run-"+i, artifact_url: "https://pwa.example.test/pwa/store_"+i,
    created_at: new Date(now-i*1000).toISOString(), updated_at: new Date(now-i*1000).toISOString(),
  }));
  builds.push({ ...builds[0], id: "other", user_id: ids.bob, run_id: "other-run", app_name: "Other Shop" });
  await seed(request, { tables: { builds }, cloud: { stores: builds.slice(0,12).map(x => ({
    store_id: x.store_id, service_status: "active", service_end_at: new Date(now+86400000).toISOString(),
    delete_at: new Date(now+15*86400000).toISOString(), is_write_allowed: true })) } });
  await signIn(context, "alice");
  await page.goto("/history");
  await expect(page.getByText("Shop 0", { exact: true })).toBeVisible();
  const originalViewport = page.viewportSize();
  const grid = page.getByText("Cloud expires", { exact: true }).first().locator("..").locator("..");
  const cells = grid.locator(":scope > div");
  await expect(cells).toHaveCount(5);
  for (const [width, columns] of [[390, 2], [768, 2], [1280, 5]]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await Promise.all(Array.from({ length: 5 }, (_, index) => cells.nth(index).boundingBox()));
    expect(boxes.every(Boolean)).toBeTruthy();
    const [first, second, third, fourth, fifth] = boxes.map(box => box!);
    expect(Math.abs(first.y - second.y)).toBeLessThan(2);
    expect(Math.abs(first.width - second.width)).toBeLessThan(2);
    if (columns === 2) {
      expect(third.y).toBeGreaterThan(first.y);
      expect(Math.abs(first.x - third.x)).toBeLessThan(2);
      expect(Math.abs(second.x - fourth.x)).toBeLessThan(2);
    } else {
      expect(Math.abs(first.y - third.y)).toBeLessThan(2);
      expect(Math.abs(first.y - fourth.y)).toBeLessThan(2);
      expect(Math.abs(first.y - fifth.y)).toBeLessThan(2);
    }
  }
  if (originalViewport) await page.setViewportSize(originalViewport);
  await expect(page.getByText("Other Shop", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.getByText("Shop 11", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download", exact: true }).first().click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  await page.getByRole("button", { name: "Renew cloud" }).first().click();
  await expect(page).toHaveURL(/\/renew-cloud\?/, { timeout: 10000 });
  expect(new URL(page.url()).searchParams.get("storeId")).toBeTruthy();
});

test("结果缺少编号与历史接口失败显示可恢复提示", async ({ page, context, request }) => {
  await signIn(context, "alice");
  await page.goto("/result");
  await expect(page.getByText(/support@thinkitdoneapp.com/).first()).toBeVisible();
  await fault(request, "GET /rest/v1/builds");
  await page.goto("/history");
  await expect(page.getByText(/Failed to load|fixture failure/).first()).toBeVisible();
});

test("历史远端产物缺失或过期时记录下载失败", async ({ context, request }) => {
  await signIn(context, "alice");
  const runId = "expired-run";
  await seed(request, {
    tables: { builds: [{ id: "expired-build", user_id: ids.alice, run_id: runId,
      app_name: "Legacy", plan: "free", status: "success", stage: "success", created_at: new Date().toISOString() }] },
    github: { status: { status: "success", workflowRunId: "123", artifactName: "legacy-package" },
      artifacts: [{ name: "legacy-package", expired: true, archive_download_url: "https://example.test/expired" }] },
  });
  const response = await context.request.get("/api/download-artifact?runId=" + runId);
  expect(response.status()).toBe(404);
  expect(await response.json()).toMatchObject({ ok: false, error: "Artifact not found or expired: legacy-package" });
  expect((await state(request)).tables.user_operation_logs.some((x: any) => x.event_name === "download_failed")).toBeTruthy();
  await seed(request, { github: { status: null } });
  expect((await context.request.get("/api/download-artifact?runId=" + runId)).status()).toBe(404);
  await seed(request, { github: { status: { status: "running" } } });
  expect((await context.request.get("/api/download-artifact?runId=" + runId)).status()).toBe(409);
});

test("续期失败仅来自已付最终失败，旧未付款不阻塞入口且实际到账统一展示", async ({ page, context, request }) => {
  const now = new Date().toISOString();
  const storeId = "store_000001";
  const paid = { user_id: ids.alice, store_id: storeId, order_kind: "renew_cloud", renew_id: "90d",
    status: "processed", paid_at: now, stripe_payment_intent_id: "CAPTURE-A", amount_total: 13900,
    currency: "usd", created_at: now, updated_at: now };
  const successful = { id: "payment-A", ...paid };
  const unpaid = { id: "old-unpaid", ...paid, status: "manual_review_required", paid_at: null,
    stripe_payment_intent_id: null, compensation_status: "manual_review_required",
    compensation_note: "internal unpaid note", updated_at: "2099-01-01T00:00:00Z" };
  const failed = { id: "payment-B", ...paid, stripe_payment_intent_id: "CAPTURE-B",
    status: "manual_review_required", compensation_status: "manual_review_required" };
  const tables = { builds: [{ id: "build-1", user_id: ids.alice, run_id: "run-1", app_name: "Renewal Shop",
    store_id: storeId, status: "success", plan: "free", created_at: now,
    download_url: "/api/download-pwa-package?runId=run-1" }], web_stripe_orders: [successful, unpaid, failed] };
  const cloud = { stores: [{ store_id: storeId, service_status: "active", is_write_allowed: true,
    service_end_at: new Date(Date.now()+90*86400000).toISOString(), delete_at: new Date(Date.now()+104*86400000).toISOString() }],
    cloud_renewal_applications: [{ order_id: successful.id, store_id: storeId, renew_id: "90d", applied_at: now, reversed_at: null }] };
  await seed(request, { tables, cloud });
  await signIn(context, "alice");
  await page.goto("/history");
  await expect(page.getByText("Renewal failed", { exact: true })).toBeVisible();
  await expect(page.getByText("Last renewal", { exact: true }).locator("..")).toContainText("90 days");
  await expect(page.getByText("internal unpaid note")).toHaveCount(0);
  await expect(page.getByRole("button", {name:"Renew cloud"})).toBeEnabled();
  // Refund completion is a terminal state; the earlier effective renewal remains visible.
  await seed(request, { tables: { ...tables, web_stripe_orders: [successful, unpaid, { ...failed, status: "refunded", refunded_at: now }] } });
  await page.reload();
  await expect(page.getByText("Last renewal", { exact: true }).locator("..")).toContainText("90 days");
  await expect(page.getByText("Renewal failed", { exact: true })).toHaveCount(0);
  await context.clearCookies();
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "商家记录" }).click();
  const card = page.getByRole("article").filter({hasText:"Renewal Shop"});
  await expect(card.getByText("最近一次续期").locator("..")).toContainText("90 天");
  await expect(card.getByText("续费次数").locator("..")).toContainText("1");
  await expect(card.getByText("累计续费").locator("..")).toContainText("$139.00");
});
