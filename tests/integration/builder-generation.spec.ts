import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { ids, reset, signIn, state, fault } from "../fixtures/integration";

const image = () => sharp({ create: { width: 256, height: 256, channels: 3,
  background: { r: 80, g: 90, b: 180 } } }).png().toBuffer();
test.beforeEach(async ({ request }) => reset(request));

test("表单校验、裁剪上传、生成和结果通过真实 Web API", async ({ page, context, request }) => {
  await signIn(context, "alice");
  await page.goto("/builder");
  await expect(page.getByPlaceholder("Enter admin email")).toHaveValue("alice@example.test");
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page.getByText("App name is required.")).toBeVisible();
  await expect(page.getByText("App icon is required.")).toBeVisible();
  await page.getByPlaceholder("Enter app name").fill("Alice Studio");
  await page.getByPlaceholder("Enter admin email").fill("shop@example.test");
  await expect(page.getByPlaceholder("Enter admin email")).toHaveValue("shop@example.test");
  await page.getByPlaceholder("Enter admin password").fill("password123");
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: await image() });
  await expect(page.getByText("Crop your Customer Hub icon")).toBeVisible();
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page).toHaveURL(/\/result\?runId=/, { timeout: 20000 });
  await expect(page.getByRole("link", { name: /Download/ }).first()).toBeVisible({ timeout: 20000 });
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /Download customer hub package/ }).click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  const data = await state(request);
  expect(data.tables.builds).toHaveLength(1);
  expect(data.tables.builds[0]).toMatchObject({ user_id: ids.alice, app_name: "Alice Studio",
    store_id: "store_000001", status: "success" });
  expect(data.cloud.stores[0]).toMatchObject({ store_id: "store_000001", service_status: "active" });
  expect(data.cloud.store_memberships).toHaveLength(1);
  expect(data.cloud.store_memberships[0]).toMatchObject({ login_name: "shop@example.test", store_id: "store_000001" });
  expect(data.cloud.store_pwa_profiles).toHaveLength(1);
  expect(Object.keys(data.objects).length).toBeGreaterThanOrEqual(7);
  await page.getByRole("button", { name: "Create another hub" }).click();
  await expect(page).toHaveURL(/\/builder$/);
  await page.goBack();
  await page.getByRole("button", { name: /history/i }).click();
  await expect(page).toHaveURL(/\/history$/);
});

test("图标裁剪取消、无效图片与上传失败可恢复", async ({ page, context, request }) => {
  await signIn(context, "alice");
  await page.goto("/builder");
  const file = page.locator('input[type="file"]');
  const dialogPromise = page.waitForEvent("dialog");
  await file.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
  const dialog = await dialogPromise;
  await dialog.accept();
  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: await image() });
  await expect(page.getByText("Crop your Customer Hub icon")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Crop your Customer Hub icon")).toHaveCount(0);
  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: await image() });
  await page.locator('input[type="range"]').fill("2");
  await fault(request, "POST /storage/v1/object/store-images/pwa-source-icons/*");
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText(/fixture failure/)).toBeVisible();
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
});

test("生成拒绝未登录、无效邮箱和额度超限", async ({ context, request }) => {
  const payload = { appName: "Studio", adminName: "alice@example.test", adminPassword: "password123" };
  expect((await context.request.post("/api/start-build", { data: payload })).status()).toBe(401);
  await signIn(context, "bob");
  expect((await context.request.post("/api/start-build", { data: { ...payload, adminName: "invalid" } })).status()).toBe(400);
  await context.clearCookies();
  await signIn(context, "alice");
  const builds = [1,2,3].map(n => ({ id: "b"+n, user_id: ids.alice, store_id: "store_"+n,
    status: "success", created_at: new Date().toISOString() }));
  await (await request.post("http://127.0.0.1:54321/__fixture/seed", { data: { tables: { builds } } })).json();
  expect((await context.request.post("/api/start-build", { data: { ...payload, adminName: "other@example.test" } })).status()).toBe(429);
  expect((await state(request)).cloud.stores || []).toHaveLength(0);
});

test("生成写入失败释放预留且不留下商户", async ({ context, request }) => {
  await signIn(context, "alice");
  await fault(request, "POST /rest/v1/builds");
  const response = await context.request.post("/api/start-build", {
    data: { appName: "Studio", adminName: "alice@example.test", adminPassword: "password123" } });
  expect(response.status()).toBe(500);
  const data = await state(request);
  expect(data.cloud.stores || []).toHaveLength(0);
  expect(Object.values(data.reservations).some((r: any) => r.aborted)).toBeTruthy();
});

test("商店创建失败释放生成预留", async ({ context, request }) => {
  await signIn(context, "alice");
  await fault(request, "POST /rest/v1/stores");
  const response = await context.request.post("/api/start-build", {
    data: { appName: "Store failure", adminName: "alice@example.test", adminPassword: "password123" },
  });
  expect(response.status()).toBe(400);
  const data = await state(request);
  expect(data.cloud.stores || []).toHaveLength(0);
  expect(Object.values(data.reservations).some((r: any) => r.aborted)).toBeTruthy();
});

test("管理员邮箱草稿按 Web 账号恢复，切换账号后使用新账号邮箱", async ({ page, context }) => {
  await signIn(context, "alice");
  await page.goto("/builder");
  const email = page.getByPlaceholder("Enter admin email");
  await expect(email).toHaveValue("alice@example.test");
  await email.fill("shop@example.test");
  await expect.poll(() => page.evaluate(() => {
    const draft = JSON.parse(sessionStorage.getItem("ndjc_builder_draft") || "{}");
    return draft.adminName;
  })).toBe("shop@example.test");
  await page.reload();
  await expect(email).toHaveValue("shop@example.test");
  await context.clearCookies();
  await signIn(context, "bob");
  await page.reload();
  await expect(email).toHaveValue("bob@example.test");
});
