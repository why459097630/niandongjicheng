import { test, expect, type Page } from "@playwright/test";
import type { AdminPaymentOrder } from "../../lib/payments/adminOrders";

const base: AdminPaymentOrder = {
  id: "11111111-1111-4111-8111-111111111111", order_kind: "renew_cloud", user_id: "user_1",
  run_id: null, store_id: "store_000001", renew_id: "30d", price_id: "paypal:renew_cloud:30d",
  stripe_session_id: "ORDER1", stripe_payment_intent_id: "CAPTURE1", status: "manual_review_required",
  compensation_status: "manual_review_required", compensation_note: null, amount_total: 4900, currency: "usd",
  paid_at: "2026-12-01T10:00:00Z", created_at: "2026-12-01T09:00:00Z", updated_at: "2026-12-01T10:00:00Z",
  processed_at: null, retry_count: 3, manual_retry_count: 0, next_retry_at: null, last_retry_at: null,
  error: "Cloud unavailable", refund_reason: null, refunded_at: null, refund_started_at: null,
  provider_refund_id: null, provider_refund_status: null, stripe_refund_id: null,
  renewal_applied_at: null, build_started_at: null, fulfillment_state: "missing", checkout_source: "pwa", merchant_name: "Test Shop",
};

async function setup(page: Page, initial = base) {
  let order = { ...initial };
  const actions: string[] = [];
  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/admin/orders?*", async route => {
    const url = new URL(route.request().url());
    const status = url.searchParams.get("status");
    const category = order.status === "payment_reversed" ? "reversed" : order.status === "refunded" ? "refunded" : order.status === "refund_pending" ? "refund_pending" : order.status === "processed" ? "renewed" : "unfulfilled";
    const items = status === "all" || status === category ? [order] : [];
    await route.fulfill({ json: { ok: true, items, total: items.length, pageSize: 20,
      stats: { processing: 0, renewed: 0, unfulfilled: category === "unfulfilled" ? 1 : 0,
        refund_pending: category === "refund_pending" ? 1 : 0, refunded: category === "refunded" ? 1 : 0, reversed: category === "reversed" ? 1 : 0 } } });
  });
  await page.route("**/api/admin/orders/refund", async route => {
    const body = route.request().postDataJSON();
    actions.push(body.action);
    if (body.action === "start") {
      expect(body.reason).toBe("Duplicate payment");
      order = { ...order, status: "refund_pending", provider_refund_id: "REFUND1", provider_refund_status: "PENDING" };
      await route.fulfill({ json: { ok: true, status: "refund_pending" } });
    } else {
      order = { ...order, status: "refunded", provider_refund_status: "COMPLETED" };
      await route.fulfill({ json: { ok: true, status: "refunded" } });
    }
  });
  await page.route("**/api/admin/orders/retry", async route => {
    actions.push("retry");
    await route.fulfill({ json: { ok: true, status: "processed" } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  return actions;
}

test("支付记录显示详情并完成退款确认与状态查询", async ({ page }) => {
  const actions = await setup(page);
  await expect(page.getByText("PayPal", { exact: true })).toBeVisible();
  await page.getByText("查看订单详情").click();
  await expect(page.getByText("Cloud unavailable")).toBeVisible();
  await page.getByRole("button", { name: "申请退款" }).click();
  await expect(page.getByRole("button", { name: "确认退款" })).toBeDisabled();
  await page.getByRole("textbox", { name: "退款原因" }).fill("Duplicate payment");
  await page.getByRole("button", { name: "确认退款" }).click();
  await expect(page.getByRole("button", { name: "查询退款状态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await page.getByRole("button", { name: "查询退款状态" }).click();
  await expect(page.getByRole("status").filter({ hasText: "退款已完成" })).toBeVisible();
  expect(actions).toEqual(["start", "reconcile"]);
});

test("筛选、重试和错误反馈", async ({ page }) => {
  const actions = await setup(page);
  await page.getByRole("button", { name: "已退款", exact: true }).click();
  await expect(page.getByText("当前筛选下暂无记录。")).toBeVisible();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: "手动续期" }).click();
  await expect(page.getByRole("dialog", { name: "确认手动续期" })).toBeVisible();
  expect(actions).toEqual([]);
  await page.getByRole("button", { name: "确认续期" }).click();
  await expect(page.getByRole("status").filter({ hasText: "订单处理完成" })).toBeVisible();
  expect(actions).toEqual(["retry"]);
  await page.unroute("**/api/admin/orders?*");
  await page.route("**/api/admin/orders?*", route => route.fulfill({ status: 500, json: { ok: false, error: "订单查询失败" } }));
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "订单查询失败" })).toBeVisible();
});

test("退款失败保留原因，待核对退款禁止重复发起", async ({ page }) => {
  await setup(page);
  await page.unroute("**/api/admin/orders/refund");
  await page.route("**/api/admin/orders/refund", route => route.fulfill({
    status: 409, json: { ok: false, error: "订单状态已变化" },
  }));
  await page.getByRole("button", { name: "申请退款" }).click();
  await page.getByRole("textbox", { name: "退款原因" }).fill("重复付款");
  await page.getByRole("button", { name: "确认退款" }).click();
  await expect(page.getByRole("dialog").getByRole("alert").filter({ hasText: "订单状态已变化" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "退款原因" })).toHaveValue("重复付款");

  await page.getByRole("button", { name: "取消" }).click();
  await page.unroute("**/api/admin/orders?*");
  await page.route("**/api/admin/orders?*", route => route.fulfill({ json: {
    ok: true, total: 1, pageSize: 20, items: [{ ...base, status: "refund_pending",
      provider_refund_id: "REFUND1", provider_refund_status: "amount_mismatch" }],
  } }));
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByText("退款结果需要人工核对", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "查询退款状态" })).toBeVisible();
});

test("已发放订单只允许补写完成状态", async ({ page }) => {
  const actions = await setup(page, { ...base, fulfillment_state: "applied", renewal_applied_at: "2026-12-01T10:00:00Z" });
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await page.getByRole("button", { name: "补写完成状态" }).click();
  await page.getByRole("button", { name: "确认处理" }).click();
  await expect(page.getByRole("status").filter({ hasText: "订单处理完成" })).toBeVisible();
  expect(actions).toEqual(["retry"]);
});

test("筛选来源和支付日期，并显示订单编号及待确认日期", async ({ page }) => {
  await setup(page);
  const requests: URL[] = [];
  page.on("request", request => {
    if (request.url().includes("/api/admin/orders?")) requests.push(new URL(request.url()));
  });
  await page.getByLabel("来源").selectOption("pwa");
  await page.getByLabel("支付日期从").fill("2026-12-01");
  await page.getByLabel("至", { exact: true }).fill("2026-12-02");
  await page.getByRole("textbox", { name: "订单、用户或商家 ID" }).fill("CAPTURE1");
  await page.getByRole("button", { name: "搜索" }).click();
  await expect.poll(() => requests.some(url => url.searchParams.get("source") === "pwa" &&
    url.searchParams.get("from") === "2026-12-01" && url.searchParams.get("to") === "2026-12-02" &&
    url.searchParams.get("q") === "CAPTURE1")).toBe(true);
  await expect(page.getByText("待确认").first()).toBeVisible();
  await page.getByText("查看订单详情").click();
  await expect(page.getByText("CAPTURE1")).toBeVisible();
  await expect(page.getByText("系统订单 ID")).toBeVisible();
});

test("已续期订单可申请退款，手动续期禁用", async ({ page }) => {
  await setup(page, { ...base, status: "processed", renewal_applied_at: "2026-12-01T10:00:00Z",
    fulfillment_state: "applied", reversal_eligible: true });
  await expect(page.getByRole("button", { name: "申请退款" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
});

test("支付记录摘要在窄屏分两列且桌面保持五列", async ({ page }) => {
  await setup(page, { ...base, store_id: "store_showcase_paid_000001",
    paid_at: "2026-12-31T15:59:59Z", renewal_start_at: "2026-12-31T15:59:59Z",
    renewal_end_at: "2027-03-31T15:59:59Z" });
  const summary = page.getByRole("region", { name: "支付记录摘要" });
  const fields = summary.locator(":scope > div > div");
  await expect(fields).toHaveCount(5);
  for (const [width, columns] of [[320, 2], [390, 2], [768, 2], [1280, 5]]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const boxes = await Promise.all(Array.from({ length: 5 }, (_, index) => fields.nth(index).boundingBox()));
      if (boxes.some(box => !box)) return false;
      return boxes.every((box, index) => {
        const first = boxes[0]!;
        const reference = boxes[index % columns]!;
        return Math.abs(box!.width - first.width) < 1 && Math.abs(box!.x - reference.x) < 1 &&
          (index < columns ? Math.abs(box!.y - first.y) < 1 : box!.y > first.y);
      });
    }).toBe(true);
    await expect.poll(() => summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test("续期与退款取消不发送请求，键盘可关闭确认弹窗", async ({ page }) => {
  const actions = await setup(page);
  const renew = page.getByRole("button", { name: "手动续期" });
  const refund = page.getByRole("button", { name: "申请退款" });
  await expect(renew).toBeEnabled();
  await expect(refund).toBeEnabled();
  await renew.click();
  const dialog = page.getByRole("dialog", { name: "确认手动续期" });
  await expect(dialog).toContainText("不会再次扣款");
  await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(renew).toBeFocused();
  await refund.click();
  await expect(page.getByRole("dialog", { name: "确认申请退款" })).toContainText("49.00 USD");
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await expect(refund).toBeFocused();
  expect(actions).toEqual([]);
});

test("权益凭据未知时两个操作保持可见且不可用", async ({ page }) => {
  const actions = await setup(page, { ...base, fulfillment_state: "unknown" });
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(actions).toEqual([]);
});

test("续期提交期间不能重复确认或取消", async ({ page }) => {
  await setup(page);
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.unroute("**/api/admin/orders/retry");
  await page.route("**/api/admin/orders/retry", async route => {
    count++;
    await gate;
    await route.fulfill({ json: { ok: true, status: "processed" } });
  });
  await page.getByRole("button", { name: "手动续期" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "确认续期" }).click();
  await expect(dialog.getByRole("button", { name: "确认续期" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "取消" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
  expect(count).toBe(1);
});

test("撤销付款单独筛选，禁用续期和退款并展示核对信息", async ({ page }) => {
  const actions = await setup(page, { ...base, status: "payment_reversed", payment_reversed_at: "2026-12-02T10:00:00Z",
    provider_reversal_event_id: "REVERSAL-1", reversal_cloud_state: "review" });
  await expect(page.getByText("支付已撤销，权益待人工核对")).toBeVisible();
  await page.getByRole("button", { name: "支付已撤销", exact: true }).click();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await page.getByText("查看订单详情").click();
  await expect(page.getByText("REVERSAL-1")).toBeVisible();
  expect(actions).toEqual([]);
});

test("关闭后收到付款只允许核对退款，禁止人工补发", async ({ page }) => {
  await setup(page, { ...base, unpaid_closed_at: "2026-12-01T10:00:00Z" });
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeEnabled();
});

test("已续期退款确认可取消，提交后两按钮禁用并查询完成", async ({ page }) => {
  const actions = await setup(page, { ...base, status: "processed", fulfillment_state: "applied",
    renewal_applied_at: "2026-12-01T10:00:00Z", reversal_eligible: true });
  const refund = page.getByRole("button", { name: "申请退款" });
  const renew = page.getByRole("button", { name: "手动续期" });
  await expect(refund).toBeEnabled();
  await expect(renew).toBeDisabled();
  await refund.click();
  await expect(page.getByRole("dialog")).toContainText("撤销续期权益");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(actions).toEqual([]);
  await refund.click();
  await page.getByRole("textbox", { name: "退款原因" }).fill("Duplicate payment");
  await page.getByRole("button", { name: "确认退款" }).click();
  await expect(refund).toBeDisabled();
  await expect(renew).toBeDisabled();
  await page.getByRole("button", { name: "查询退款状态" }).click();
  await expect(page.getByRole("status").filter({ hasText: "退款已完成" })).toBeVisible();
  await expect(refund).toBeDisabled();
  expect(actions).toEqual(["start", "reconcile"]);
});

test("云端证据未知或缺失时不允许对已续期订单退款", async ({ page }) => {
  await setup(page, { ...base, status: "processed", fulfillment_state: "unknown", reversal_eligible: false });
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
});
