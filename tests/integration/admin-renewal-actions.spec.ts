import { test, expect, type APIRequestContext, type BrowserContext } from "@playwright/test";
import { ids, reset, seed, signIn, state, fault } from "../fixtures/integration";

const storeId = "store_000001";
const originalEnd = new Date(Date.now() + 10 * 86400000).toISOString();

test.beforeEach(async ({ request }) => reset(request));

// Create and capture an actual application order against the isolated provider.
// Fail only fulfillment so the Admin receives a paid, unfulfilled order.
async function paidUnfulfilled(request: APIRequestContext, context: BrowserContext) {
  await seed(request, {
    tables: { builds: [{ id: "build-1", user_id: ids.alice, store_id: storeId,
      run_id: "run-1", app_name: "Alice Shop", status: "success", plan: "free" }] },
    cloud: { stores: [{ store_id: storeId, service_status: "active", is_write_allowed: true,
      service_end_at: originalEnd, delete_at: new Date(Date.parse(originalEnd) + 14 * 86400000).toISOString() }],
      store_pwa_profiles: [{ store_id: storeId, app_name: "Alice Shop" }] },
  });
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  expect(created.status()).toBe(200);
  const { paypalOrderId } = await created.json();
  const snapshot = await state(request);
  snapshot.paypal[paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: snapshot.paypal });
  await fault(request, "POST /rest/v1/rpc/apply_cloud_renewal");
  expect((await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId } })).ok()).toBeTruthy();
  const failed = await state(request);
  const order = failed.tables.web_stripe_orders[0];
  expect(order.paid_at).toBeTruthy();
  expect(failed.cloud.stores[0].service_end_at).toBe(originalEnd);
  Object.assign(order, { status: "manual_review_required", compensation_status: "manual_review_required",
    next_retry_at: null });
  await seed(request, { tables: failed.tables });
  await context.clearCookies();
  await signIn(context, "admin");
  return order.id as string;
}

test("Admin 手动续期确认后完成并防止重复发放", async ({ page, context, request }) => {
  const orderId = await paidUnfulfilled(request, context);
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  const renew = page.getByRole("button", { name: "手动续期" });
  await expect(renew).toBeEnabled();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeEnabled();
  await renew.click();
  const dialog = page.getByRole("dialog", { name: "确认手动续期" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认续期" })).toBeEnabled();
  const response = page.waitForResponse(r => r.url().endsWith("/api/admin/orders/retry") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "确认续期" }).click();
  expect(await (await response).json()).toMatchObject({ ok: true, status: "processed" });
  await expect(page.getByRole("status").filter({ hasText: "订单处理完成" })).toBeVisible();
  await expect(renew).toBeDisabled();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeEnabled();
  const completed = await state(request);
  expect(completed.tables.web_stripe_orders[0].status).toBe("processed");
  expect(Date.parse(completed.cloud.stores[0].service_end_at) - Date.parse(originalEnd)).toBe(30 * 86400000);
  expect(completed.cloud.cloud_renewal_applications).toHaveLength(1);
  await context.request.post("/api/admin/orders/retry", { data: { orderId } });
  const repeated = await state(request);
  expect(repeated.cloud.stores[0].service_end_at).toBe(completed.cloud.stores[0].service_end_at);
  expect(repeated.cloud.cloud_renewal_applications).toHaveLength(1);
  await context.clearCookies();
  await signIn(context, "alice");
  await page.goto("/history");
  await expect(page.getByText("Last renewal", { exact: true }).locator("..")).toContainText("30 days");
  await expect(page.getByText("Renewal failed", { exact: true })).toHaveCount(0);
});

test("Admin 首次确认退款成功，释放占用且重复请求不重复退款", async ({ page, context, request }) => {
  const orderId = await paidUnfulfilled(request, context);
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  const refund = page.getByRole("button", { name: "申请退款" });
  await expect(refund).toBeEnabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeEnabled();
  await refund.click();
  const dialog = page.getByRole("dialog", { name: "确认申请退款" });
  await expect(dialog.getByRole("button", { name: "确认退款" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "退款原因" }).fill("Test refund");
  const response = page.waitForResponse(r => r.url().endsWith("/api/admin/orders/refund") && r.request().method() === "POST");
  await dialog.getByRole("button", { name: "确认退款" }).click();
  expect(await (await response).json()).toMatchObject({ ok: true, status: "refunded" });
  await expect(page.getByRole("status").filter({ hasText: "退款已完成" })).toBeVisible();
  await expect(refund).toBeDisabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await page.getByRole("button", { name: "已退款", exact: true }).click();
  await expect(page.getByText("Alice Shop", { exact: true })).toBeVisible();
  let result = await state(request);
  expect(result.tables.web_stripe_orders[0].status).toBe("refunded");
  expect(result.cloud.stores[0].service_end_at).toBe(originalEnd);
  expect(result.cloud.ndjc_renewal_holds || []).toHaveLength(0);
  expect(Object.keys(result.refunds || {})).toHaveLength(1);
  await context.request.post("/api/admin/orders/refund", { data: { orderId, action: "start", reason: "Test refund" } });
  result = await state(request);
  expect(Object.keys(result.refunds || {})).toHaveLength(1);
  expect(result.calls.filter((c: {method: string; path: string}) =>
    c.method === "POST" && /\/payments\/captures\/.*\/refund$/.test(c.path))).toHaveLength(1);
});

test("自动续期流程未结束不展示支付条且禁止人工操作", async ({ context, request }) => {
  const orderId = await paidUnfulfilled(request, context);
  const snapshot = await state(request);
  Object.assign(snapshot.tables.web_stripe_orders[0], {
    status: "failed", compensation_status: "pending_retry", next_retry_at: new Date(Date.now()+86400000).toISOString()
  });
  await seed(request, { tables: snapshot.tables });
  const listed = await context.request.get("/api/admin/orders?status=all");
  expect((await listed.json()).items).toHaveLength(0);
  expect((await context.request.post("/api/admin/orders/retry", { data: { orderId } })).status()).toBe(409);
  expect((await context.request.post("/api/admin/orders/refund", { data: { orderId, action:"start", reason:"Not finished" } })).status()).toBe(409);
  const unchanged = await state(request);
  expect(unchanged.tables.web_stripe_orders[0].compensation_status).toBe("pending_retry");
  expect(unchanged.cloud.stores[0].service_end_at).toBe(originalEnd);
});

test("已续期订单退款后恢复原到期日，重复提交不重复退款", async ({ page, context, request }) => {
  const orderId = await paidUnfulfilled(request, context);
  const retry = await context.request.post("/api/admin/orders/retry", { data: { orderId } });
  expect(retry.ok()).toBeTruthy();
  const before = await state(request);
  expect(before.tables.web_stripe_orders[0].status).toBe("processed");
  expect(Date.parse(before.cloud.stores[0].service_end_at) - Date.parse(originalEnd)).toBe(30 * 86400000);
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  const refund = page.getByRole("button", { name: "申请退款" });
  await expect(refund).toBeEnabled();
  await refund.click();
  await page.getByRole("textbox", { name: "退款原因" }).fill("Duplicate payment");
  const response = page.waitForResponse(r => r.url().endsWith("/api/admin/orders/refund") && r.request().method() === "POST");
  await page.getByRole("button", { name: "确认退款" }).click();
  expect(await (await response).json()).toMatchObject({ ok: true, status: "refunded" });
  await expect(refund).toBeDisabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  const after = await state(request);
  expect(after.cloud.stores[0].service_end_at).toBe(originalEnd);
  expect(after.cloud.cloud_renewal_applications[0].reversed_at).toBeTruthy();
  expect(Object.keys(after.refunds)).toHaveLength(1);
  await context.request.post("/api/admin/orders/refund", { data: { orderId, action: "start", reason: "Duplicate payment" } });
  expect(Object.keys((await state(request)).refunds)).toHaveLength(1);
});
