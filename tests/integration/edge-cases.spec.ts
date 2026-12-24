import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { fault, ids, reset, seed, signIn, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("切换账户先退出并要求 Google 重新选择账号", async ({ page, context }) => {
  await signIn(context, "alice");
  let authorize = "";
  await page.route("**/auth/v1/authorize?*", async route => {
    authorize = route.request().url();
    await route.fulfill({ contentType: "text/html", body: "<p>Choose account</p>" });
  });
  await page.goto("/builder");
  await page.getByTitle("alice@example.test").click();
  await page.getByRole("button", { name: "Switch account" }).click();
  await expect.poll(() => authorize).not.toBe("");
  expect(new URL(authorize).searchParams.get("prompt")).toBe("select_account");
  expect((await context.request.get("/api/build-list")).status()).toBe(401);
  await context.request.get("/auth/callback?code=fixture-bob&next=%2Fbuilder", { maxRedirects: 0 });
  await page.goto("/builder");
  await expect(page.getByPlaceholder("Sign in to set your email")).toHaveValue("bob@example.test");
});

test("裁剪拖动、尺寸限制、图标替换和上传边界", async ({ page, context, request }) => {
  const png = (size: number, background: string) => sharp({ create: { width: size, height: size, channels: 3, background } }).png().toBuffer();
  const small = await png(64, "red"), first = await png(256, "red"), second = await png(256, "blue");
  expect((await request.post("/api/pwa-icons/upload-source", { multipart: { iconFile: { name: "x.png", mimeType: "image/png", buffer: first } } })).status()).toBe(401);
  await signIn(context, "alice");
  expect((await context.request.post("/api/pwa-icons/upload-source", { multipart: { iconFile: { name: "x.txt", mimeType: "text/plain", buffer: first } } })).status()).toBe(400);
  expect((await context.request.post("/api/pwa-icons/upload-source", { multipart: { iconFile: { name: "x.png", mimeType: "image/png", buffer: Buffer.alloc(5*1024*1024+1) } } })).status()).toBe(400);
  await page.goto("/builder");
  const file = page.locator('input[type="file"]');
  const dialog = page.waitForEvent("dialog");
  await file.setInputFiles({ name: "small.png", mimeType: "image/png", buffer: small });
  expect((await dialog).message()).toContain("too small");
  await (await dialog).accept();
  await file.setInputFiles({ name: "first.png", mimeType: "image/png", buffer: first });
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Crop your Customer Hub icon")).toHaveCount(0);
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
  await file.setInputFiles({ name: "cancel.png", mimeType: "image/png", buffer: first });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
  await file.setInputFiles({ name: "second.png", mimeType: "image/png", buffer: second });
  const zoom = page.locator('input[type="range"]');
  await zoom.fill("2");
  const crop = page.getByAltText("Icon crop source").locator("..");
  await crop.scrollIntoViewIfNeeded();
  const box = await crop.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width/2, box!.y + box!.height/2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width/2 + 80, box!.y + box!.height/2 + 40, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByAltText("Icon crop source")).toHaveAttribute("style", /\+ [1-9]/);
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Crop your Customer Hub icon")).toHaveCount(0);
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
  const objects = Object.values((await state(request)).objects) as any[];
  expect(objects.length).toBeGreaterThanOrEqual(2);
  expect(objects.at(-1).bytes).not.toBe(objects[0].bytes);
  await page.getByPlaceholder("Enter app name").fill("Icon replacement");
  await page.getByPlaceholder("Enter admin password").fill("password123");
  let submitted = "";
  await page.route("**/api/start-build", async route => {
    submitted = route.request().postDataJSON().iconUrl;
    await route.fulfill({ status: 500, json: { ok: false, error: "Test stop" } });
  });
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page.getByText("Test stop")).toBeVisible();
  expect(submitted).toBeTruthy();
  expect(decodeURIComponent(submitted)).toContain(Object.keys((await state(request)).objects).at(-1)!);
});

test("旧 checkout 只恢复允许的参数并清空密码草稿", async ({ page, context }) => {
  await signIn(context, "alice");
  await page.goto("/checkout?appName=Demo&module=feature-showcase&password=secret");
  await expect(page).toHaveURL(/\/builder\?appName=Demo&module=feature-showcase/);
  await expect(page.getByPlaceholder("Enter app name")).toHaveValue("Demo");
  await page.getByPlaceholder("Enter admin password").fill("password123");
  await page.reload();
  await expect(page.getByPlaceholder("Enter admin password")).toHaveValue("");
  await page.getByPlaceholder("Enter app name").fill("Draft name");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("ndjc_builder_draft"))).toContain("Draft name");
  await page.goto("/builder");
  await expect(page.getByPlaceholder("Enter app name")).toHaveValue("Draft name");
});

test("生成期间禁止重复提交，失败后保留表单并可重试", async ({ page, context }) => {
  await signIn(context, "alice");
  await page.goto("/builder");
  await page.getByPlaceholder("Enter app name").fill("Retry Studio");
  for (const invalid of ["12345", "x".repeat(65)]) {
    await page.getByPlaceholder("Enter admin password").fill(invalid);
    await page.getByRole("button", { name: "Generate customer hub" }).click();
    await expect(page.getByText("Enter an admin password between 6 and 64 characters.")).toBeVisible();
  }
  await page.getByPlaceholder("Enter admin password").fill("password123");
  const icon = await sharp({ create: { width: 256, height: 256, channels: 3, background: "blue" } }).png().toBuffer();
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: icon });
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  await page.route("**/api/start-build", async route => {
    attempts++;
    if (attempts === 1) {
      await pending;
      await route.fulfill({ status: 500, json: { ok: false, error: "Build temporarily unavailable" } });
    } else {
      await route.continue();
    }
  });
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page.getByRole("button", { name: "Preparing..." })).toBeDisabled();
  await expect.poll(() => attempts).toBe(1);
  release();
  await expect(page.getByText("Build temporarily unavailable")).toBeVisible();
  await expect(page.getByPlaceholder("Enter app name")).toHaveValue("Retry Studio");
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page).toHaveURL(/\/result\?runId=/);
  expect(attempts).toBe(2);
});

test("历史翻页失败保留已有记录并可重试", async ({ page, context, request }) => {
  const now = Date.now();
  const builds = Array.from({ length: 12 }, (_, i) => ({
    id: "b"+i, user_id: ids.alice, run_id: "r"+i, app_name: "History "+i, store_id: "store_"+i,
    status: "success", stage: "success", plan: "free", module_name: "feature-showcase", ui_pack_name: "ui-pack-showcase-greenpink",
    created_at: new Date(now-i*1000).toISOString(), updated_at: new Date(now-i*1000).toISOString(),
    download_url: "/api/download-pwa-package?runId=r"+i, artifact_url: "https://pwa.example.test/pwa/store_"+i,
  }));
  await seed(request, { tables: { builds }, cloud: { stores: builds.map(b => ({
    store_id: b.store_id, service_status: "active", service_end_at: new Date(now+86400000).toISOString(),
    delete_at: new Date(now+15*86400000).toISOString(), is_write_allowed: true,
  })) } });
  await signIn(context, "alice");
  let fail = true;
  let firstPageRequests = 0;
  let failedPageRequests = 0;
  await page.route("**/api/build-list?*", route => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
    if (offset === 0) firstPageRequests++;
    if (offset > 0 && fail) {
      failedPageRequests++;
      return route.fulfill({ status: 503, json: { ok: false, error: "Page unavailable" } });
    }
    return route.continue();
  });
  await page.goto("/history");
  await expect(page.getByText("History 0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).scrollIntoViewIfNeeded();
  await expect(page.getByText("Page unavailable")).toBeVisible();
  await expect(page.getByText("History 0", { exact: true })).toBeVisible();
  await expect.poll(() => firstPageRequests, { timeout: 10000 }).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("Page unavailable")).toBeVisible();
  expect(failedPageRequests).toBe(1);
  fail = false;
  await page.getByRole("button", { name: "Retry loading more" }).click();
  await expect(page.getByText("History 11", { exact: true })).toBeVisible();
  await expect.poll(() => firstPageRequests, { timeout: 10000 }).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("History 0", { exact: true })).toHaveCount(1);
});

test("已删除商户与生成失败记录不提供下载或续费", async ({ page, context, request }) => {
  const now = new Date().toISOString();
  const common = { user_id: ids.alice, plan: "free", module_name: "feature-showcase",
    ui_pack_name: "ui-pack-showcase-greenpink", created_at: now, updated_at: now };
  await seed(request, { tables: { builds: [
    { ...common, id: "deleted", run_id: "deleted-run", app_name: "Deleted Hub", store_id: "store_deleted",
      status: "success", stage: "success", download_url: "/api/download-pwa-package?runId=deleted-run" },
    { ...common, id: "failed", run_id: "failed-run", app_name: "Failed Hub", status: "failed", stage: "failed" },
  ] }, cloud: { stores: [{ store_id: "store_deleted", service_status: "deleted", is_write_allowed: false,
    service_end_at: now, delete_at: now }] } });
  await signIn(context, "alice");
  await page.goto("/history");
  await expect(page.getByText("Deleted Hub", { exact: true })).toBeVisible();
  await expect(page.getByText("Failed Hub", { exact: true })).toBeVisible();
  await expect(page.locator('[aria-disabled="true"]').filter({ hasText: "Cloud deleted" })).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Renew cloud" })).toHaveCount(0);
});

test("后台状态卡进入对应商家筛选，自动回复保存失败保留内容", async ({ page, context, request }) => {
  const now = Date.now();
  await seed(request, { tables: { builds: [{ id: "b", user_id: ids.alice, run_id: "r", app_name: "Soon Shop",
    store_id: "store_1", status: "success", plan: "free", created_at: new Date(now).toISOString() }],
    profiles: [{ id: ids.alice, email: "alice@example.test", created_at: new Date(now).toISOString() }] },
    cloud: { stores: [{ store_id: "store_1", service_status: "active", service_end_at: new Date(now+86400000).toISOString(),
      delete_at: new Date(now+15*86400000).toISOString() }] } });
  await signIn(context, "admin");
  await page.goto("/admin");
  for (const [label, value] of [["试用中", "trial"], ["正常付费", "active"], ["已过期", "expired"], ["已删除", "deleted"]]) {
    await page.getByRole("button", { name: new RegExp(label) }).click();
    await expect(page.getByLabel("云端状态")).toHaveValue(value);
    await page.getByRole("button", { name: "运营总览" }).click();
  }
  await page.getByRole("button", { name: /即将到期/ }).click();
  await expect(page.getByLabel("云端状态")).toHaveValue("expiring");
  await expect(page.getByText("Soon Shop")).toBeVisible();
  await page.getByRole("button", { name: "客服聊天" }).click();
  await page.getByText("自动回复设置", { exact: true }).click();
  await page.getByLabel("开启自动回复").check();
  const text = page.locator("textarea").first();
  await text.fill("Saved draft");
  await fault(request, "POST /rest/v1/support_auto_reply_settings");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/Failed to save auto reply settings/)).toBeVisible();
  await expect(text).toHaveValue("Saved draft");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("自动回复设置已保存。")).toBeVisible();
});
