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
  await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toBeEnabled();
});

test("已到期显示付款确认起算", async ({ page }) => {
  const current = store("read_only", Date.now() - day, Date.now() + 13 * day);
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
  await open(page);
  await expect(page.getByText("Upon payment confirmation", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toBeEnabled();
});

for (const mode of ["deleted", "deadline"]) {
  test(mode + " 隐藏续费入口", async ({ page }) => {
    const current = store(mode === "deleted" ? "deleted" : "read_only", Date.now() - 20 * day, Date.now() - day);
    await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote, store: current } }));
    await open(page);
    await expect(page.getByText("This cloud store can no longer be renewed.")).toBeVisible();
    await expect(page.getByRole("button", { name: /30 days renewal/ })).toHaveCount(0);
    await expect(page.getByText("Estimated new expiry", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toHaveCount(0);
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
  await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toBeEnabled();
});

test("付款前状态变为已删除时不创建订单", async ({ page }) => {
  let calls = 0;
  let orders = 0;
  await page.route("**/api/cloud-renewal-status?*", r => r.fulfill({ json: { ok: true, ...quote,
    store: ++calls === 1 ? store("active", Date.now() + day) : store("deleted", Date.now() - day) } }));
  await page.route("**/api/paypal/create-renew-order", r => { orders++; return r.fulfill({ json: { ok: false } }); });
  await open(page);
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
  await expect(page.getByText("This cloud store can no longer be renewed.")).toBeVisible();
  expect(orders).toBe(0);
});

test("缺少商户时提示从历史记录选择", async ({ page }) => {
  await page.goto("/renew-cloud");
  await expect(page.getByText("Select a customer hub from History to renew.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toHaveCount(0);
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
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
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
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
  await expect(page.getByText("Prices changed. Review the updated price before continuing.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Continue with PayPal/ })).toContainText("$279.00");
  expect(orders).toBe(0);
});

test("创建后冻结套餐，取消后可更换套餐并创建新订单", async ({ page, context }) => {
  const current = store("active", Date.now() + 10 * day);
  let block: { orderId: string; renewId: string; checkoutState: string } | null = null;
  let created = 0;
  let cancels = 0;
  const approvalUrl = "https://www.sandbox.paypal.com/checkout/123";
  await context.route("https://www.sandbox.paypal.com/**", r => r.fulfill({ contentType: "text/html", body: "<h1>PayPal</h1>" }));
  await page.route("**/api/cloud-renewal-status*", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: { ok: true, ...quote, store: current,
      renewal: { renewalFailed: false, blockingOrder: block } } });
    const body = r.request().postDataJSON();
    if (body.action === "cancel") { cancels++; block = null; return r.fulfill({ json: { ok: true, checkoutState: "closed_unpaid" } }); }
    return r.fulfill({ json: { ok: true, checkoutState: "checkout_created", approvalUrl } });
  });
  await page.route("**/api/paypal/create-renew-order", r => {
    const body = r.request().postDataJSON(); created++;
    block = { orderId: String(created), renewId: body.renewId, checkoutState: "checkout_created" };
    return r.fulfill({ json: { ok: true, url: approvalUrl } });
  });
  await open(page);
  const cancel = page.getByRole("button", { name: "Cancel order" });
  await expect(cancel).toBeDisabled();
  await page.getByRole("button", { name: /30 days renewal/ }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
  const popup = await popupPromise;
  await expect(popup.getByRole("heading", { name: "PayPal" })).toBeVisible();
  await popup.close();
  await expect(page.getByRole("button", { name: "Resume PayPal" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /90 days renewal/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("button", { name: "Resume PayPal" })).toBeEnabled();
  await cancel.click();
  await expect(page.getByText("Checkout canceled.")).toBeVisible();
  await expect(cancel).toBeDisabled();
  await page.getByRole("button", { name: /90 days renewal/ }).click();
  const nextPopup = page.waitForEvent("popup");
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
  const secondPopup = await nextPopup;
  await expect(secondPopup.getByRole("heading", { name: "PayPal" })).toBeVisible();
  await secondPopup.close();
  expect(created).toBe(2);
  expect(cancels).toBe(1);
});

test("取消失败保留原订单，付款处理中禁止取消", async ({ page }) => {
  const current = store("active", Date.now() + 10 * day);
  let processing = false;
  let creates = 0;
  const block = { orderId: "one", renewId: "90d", checkoutState: "checkout_created" };
  await page.route("**/api/cloud-renewal-status*", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: { ok: true, ...quote, store: current,
      renewal: { renewalFailed: false, blockingOrder: block } } });
    const body = r.request().postDataJSON();
    if (body.action === "cancel") return r.fulfill({ status: 409, json: { ok: false, error: "Payment changed." } });
    return r.fulfill({ json: { ok: true, checkoutState: processing ? "processing" : "checkout_created",
      approvalUrl: "https://www.sandbox.paypal.com/checkout/123" } });
  });
  await page.route("**/api/paypal/create-renew-order", r => { creates++; return r.fulfill({ json: { ok: false } }); });
  await open(page);
  const cancel = page.getByRole("button", { name: "Cancel order" });
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(page.getByText("Payment changed.")).toBeVisible();
  await expect(page.getByRole("button", { name: /30 days renewal/ })).toBeDisabled();
  processing = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(cancel).toBeDisabled();
  expect(creates).toBe(0);
});

test("恢复原订单只打开可信 PayPal 地址，校验失败不创建新订单", async ({ page, context }) => {
  const current = store("active", Date.now() + 10 * day);
  const block = { orderId: "existing", renewId: "30d", checkoutState: "checkout_created" };
  let safe = false;
  let creates = 0;
  await context.route("https://www.sandbox.paypal.com/**", r => r.fulfill({ contentType: "text/html", body: "<h1>Original PayPal order</h1>" }));
  await page.route("**/api/cloud-renewal-status*", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: { ok: true, ...quote, store: current,
      renewal: { renewalFailed: false, blockingOrder: block } } });
    return r.fulfill({ json: { ok: true, checkoutState: "checkout_created",
      approvalUrl: safe ? "https://www.sandbox.paypal.com/checkout/original" : "https://paypal.com.example.test/checkout" } });
  });
  await page.route("**/api/paypal/create-renew-order", r => { creates++; return r.fulfill({ json: { ok: false } }); });
  await open(page);
  await expect(page.getByRole("button", { name: "Cancel order" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Check payment" })).toBeDisabled();
  safe = true;
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("button", { name: "Resume PayPal" })).toBeEnabled();
  const popupPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "Resume PayPal" }).click();
  const popup = await popupPromise;
  await expect(popup.getByRole("heading", { name: "Original PayPal order" })).toBeVisible();
  await popup.close();
  expect(creates).toBe(0);
});

test("云端已不可续费时仍可关闭未付款订单", async ({ page }) => {
  const current = store("deleted", Date.now() - day);
  let canceled = false;
  await page.route("**/api/cloud-renewal-status*", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: { ok: true, ...quote, store: current,
      renewal: { renewalFailed: false, blockingOrder: canceled ? null :
        { orderId: "existing", renewId: "30d", checkoutState: "checkout_created" } } } });
    const body = r.request().postDataJSON();
    if (body.action === "cancel") { canceled = true; return r.fulfill({ json: { ok: true, checkoutState: "closed_unpaid" } }); }
    return r.fulfill({ json: { ok: true, checkoutState: "checkout_created",
      approvalUrl: "https://www.sandbox.paypal.com/checkout/original" } });
  });
  await open(page);
  await expect(page.getByRole("button", { name: "Resume PayPal" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByText("Checkout canceled.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
});
