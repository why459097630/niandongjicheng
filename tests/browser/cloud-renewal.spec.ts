import { test, expect, type Page } from "@playwright/test";

const id = "store_000001";
const day = 86400000;
const quote = { currency: "USD", periods: [
  { id: "30d", days: 30, amountCents: 4900 }, { id: "90d", days: 90, amountCents: 13900 },
  { id: "180d", days: 180, amountCents: 26900 },
] };
function store(status: string, end: number, deletion: number | null = null) {
  return { store_id: id, service_status: status, service_end_at: new Date(end).toISOString(),
    delete_at: deletion === null ? null : new Date(deletion).toISOString() };
}
async function open(page: Page) {
  await page.goto("/renew-cloud?storeId=" + id + "&appName=Test");
}

test("未到期显示起算日期并随周期变化", async ({ page }) => {
  const current = store("active", Date.now() + 10 * day, Date.now() + 24 * day);
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
  await open(page);
  await expect(page.getByText("Renewal start", { exact: true })).toBeVisible();
  const expiry = page.getByText("Estimated new expiry", { exact: true }).locator("..");
  const before = await expiry.textContent();
  await page.getByRole("button", { name: /30 days renewal/ }).click();
  await expect(expiry).not.toHaveText(before || "");
  await expect(page.getByRole("button", { name: /Confirm and pay/ })).toBeEnabled();
});

test("已到期显示付款确认起算", async ({ page }) => {
  const current = store("read_only", Date.now() - day, Date.now() + 13 * day);
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
  await open(page);
  await expect(page.getByText("Upon payment confirmation", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirm and pay/ })).toBeEnabled();
});

for (const mode of ["deleted", "deadline"]) {
  test(mode + " 隐藏续费入口", async ({ page }) => {
    const current = store(mode === "deleted" ? "deleted" : "read_only", Date.now() - 20 * day, Date.now() - day);
    await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
    await open(page);
    await expect(page.getByText("This cloud store can no longer be renewed.")).toBeVisible();
    await expect(page.getByRole("button", { name: /30 days renewal/ })).toHaveCount(0);
    await expect(page.getByText("Estimated new expiry", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Confirm and pay/ })).toHaveCount(0);
  });
}

test("状态获取失败后可重试", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/cloud-renewal-status?*", r => ++calls === 1
    ? r.fulfill({ status: 503, json: { ok: false } })
    : r.fulfill({ json: { ok: true, ...quote, store: store("active", Date.now() + day) } }));
  await open(page);
  await expect(page.getByText("Unable to verify cloud status.")).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("button", { name: /Confirm and pay/ })).toBeEnabled();
});

test("付款前状态变为已删除时不创建订单", async ({ page }) => {
  let calls = 0;
  let orders = 0;
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote,
    store: ++calls === 1 ? store("active", Date.now() + day) : store("deleted", Date.now() - day) } }));
  await page.route("**/api/paypal/create-renew-order", r => { orders++; return r.fulfill({ json: { ok: false } }); });
  await open(page);
  await page.getByRole("button", { name: /Confirm and pay/ }).click();
  await expect(page.getByText("This cloud store can no longer be renewed.")).toBeVisible();
  expect(orders).toBe(0);
});

test("缺少商户时提示从历史记录选择", async ({ page }) => {
  await page.goto("/renew-cloud");
  await expect(page.getByText("Select a customer hub from History to renew.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirm and pay/ })).toHaveCount(0);
});

test("状态确认后按所选周期创建订单", async ({ page }) => {
  const current = store("active", Date.now() + 10 * day);
  let statusCalls = 0;
  let order: unknown;
  await page.route("**/api/cloud-renewal-status?*", r => {
    statusCalls++;
    return r.fulfill({ json: { ok: true, ...quote, store: current } });
  });
  await page.route("**/api/paypal/create-renew-order", r => {
    order = r.request().postDataJSON();
    return r.fulfill({ status: 409, json: { ok: false, error: "Payment already in progress." } });
  });
  await open(page);
  await page.getByRole("button", { name: /90 days renewal/ }).click();
  await page.getByRole("button", { name: /Confirm and pay/ }).click();
  await expect(page.getByText("Payment already in progress.")).toBeVisible();
  expect(statusCalls).toBeGreaterThanOrEqual(2);
  expect(order).toEqual({ storeId: id, renewId: "90d", expectedAmount: 13900, expectedCurrency: "USD" });
});

test("剩余不足十二天按实际时长向上取整", async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  const current = store("active", now + 11.5 * day);
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
  await open(page);
  await expect(page.getByText("12 days left", { exact: true })).toBeVisible();
});

test("报价变化时更新金额并要求重新确认", async ({ page }) => {
  let calls = 0;
  let orders = 0;
  const current = store("active", Date.now() + 10 * day);
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: {
    ok: true, store: current, ...quote,
    periods: ++calls === 1 ? quote.periods : quote.periods.map(p => p.id === "180d" ? { ...p, amountCents: 27900 } : p),
  } }));
  await page.route("**/api/paypal/create-renew-order", r => { orders++; return r.fulfill({ status: 409, json: { ok: false } }); });
  await open(page);
  await page.getByRole("button", { name: /Confirm and pay/ }).click();
  await expect(page.getByText("Prices changed. Review the updated price before continuing.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirm and pay/ })).toContainText("$279.00");
  expect(orders).toBe(0);
});
