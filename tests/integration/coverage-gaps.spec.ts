import { test, expect } from "@playwright/test";
import { ids, reset, seed, signIn, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("后台支付搜索、翻页、清除和筛选重置页码", async ({ page, context, request }) => {
  const now = Date.now();
  const orders = Array.from({ length: 23 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    user_id: ids.alice, store_id: `store_${String(i + 1).padStart(6, "0")}`,
    order_kind: "renew_cloud", status: "manual_review_required",
    paid_at: new Date(now - i * 1000).toISOString(),
    created_at: new Date(now - i * 1000).toISOString(), updated_at: new Date(now).toISOString(),
  }));
  await seed(request, { tables: { web_stripe_orders: orders } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  await expect(page.getByRole("button", { name: "上一页" })).toBeDisabled();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await expect(page.getByRole("button", { name: "下一页" })).toBeDisabled();
  const input = page.getByRole("textbox", { name: "订单、用户或商家 ID" });
  await input.fill("store_000023");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("store_000023", { exact: true })).toBeVisible();
  await expect(page.getByText("2 / 2")).toHaveCount(0);
  await page.getByRole("button", { name: "清除" }).click();
  await expect(input).toHaveValue("");
  await expect(page.getByText("1 / 2")).toBeVisible();
  await page.getByRole("button", { name: "已退款", exact: true }).click();
  await expect(page.getByText("当前筛选下暂无记录。")).toBeVisible();
  await expect(page.getByText("1 / 2")).toHaveCount(0);
  expect((await context.request.get("/api/admin/orders?q=invalid%2Cquery")).status()).toBe(400);
  expect((await context.request.get("/api/admin/orders?page=0")).status()).toBe(400);
});

test("首页导航逐项定位，品牌入口返回首页", async ({ page, isMobile }) => {
  await page.goto("/");
  if (!isMobile) {
    for (const [label, id] of [["Customer Hub", "features"], ["How it works", "how-it-works"],
      ["FAQ", "faq"], ["Trust", "trust"]]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await expect(page.locator("#" + id)).toBeInViewport();
    }
  }
  await page.getByRole("link", { name: "Go to home page" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: /Bookings, chat & updates/ })).toBeVisible();
});

test("OAuth 成功与失败回调都不能跳转到外部站点", async ({ context, page }) => {
  await page.route("**/auth/v1/authorize?*", route =>
    route.fulfill({ contentType: "text/html", body: "<p>Fixture Google approval</p>" }));
  for (const next of ["https://example.test", "//example.test", "/builder"]) {
    await context.clearCookies();
    await page.goto("/builder");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Fixture Google approval")).toBeVisible();
    const response = await context.request.get("/auth/callback?" +
      new URLSearchParams({ code: "fixture-alice", next }), { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    const location = new URL(response.headers().location);
    expect(location.hostname).toBe("localhost");
    if (next === "/builder") expect(location.pathname).toBe("/builder");
    if (next.startsWith("https:")) expect(location.pathname).toBe("/");
  }
  await context.clearCookies();
  await page.goto("/builder");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Fixture Google approval")).toBeVisible();
  const failed = await context.request.get("/auth/callback?code=invalid&next=https%3A%2F%2Fexample.test", { maxRedirects: 0 });
  expect(new URL(failed.headers().location).origin).toBe("http://localhost:3201");
  expect(new URL(failed.headers().location).pathname).toBe("/");
});

test("生成接口逐项拒绝缺失字段，历史分页参数回退到安全默认值", async ({ context }) => {
  await signIn(context, "alice");
  for (const [data, error] of [
    [{}, "appName is required."],
    [{ appName: "Shop" }, "adminName is required."],
    [{ appName: "Shop", adminName: "invalid" }, "adminName must be a valid email address"],
    [{ appName: "Shop", adminName: "alice@example.test" }, "adminPassword is required."],
    [{ appName: "Shop", adminName: "alice@example.test", adminPassword: "123" }, "adminPassword must be between"],
  ] as const) {
    const response = await context.request.post("/api/start-build", { data });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toContain(error);
  }
  const history = await context.request.get("/api/build-list?limit=-5&offset=-1");
  expect(history.status()).toBe(200);
  expect((await history.json()).items).toEqual([]);
});

test("管理员加载更早消息时保留当前消息和同时间戳顺序", async ({ page, context, request }) => {
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "history-guest" } })).json();
  const snapshot = await state(request);
  const id = boot.conversation.id;
  const messages = Array.from({ length: 105 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    conversation_id: id, sender_role: "user", body: "History message " + (i + 1),
    created_at: "2026-12-24T08:00:00.000Z",
  }));
  Object.assign(snapshot.tables.support_conversations[0], {
    user_email: "history@example.test", last_message_preview: "History message 105",
  });
  await seed(request, { tables: { ...snapshot.tables, support_messages: messages } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await page.getByRole("button", { name: /history@example.test/ }).click();
  await expect(page.getByText("History message 105", { exact: true }).last()).toBeVisible();
  await expect(page.getByText("History message 1", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "加载更早消息" }).click();
  await expect(page.getByText("History message 1", { exact: true })).toBeVisible();
  await expect(page.getByText("History message 105", { exact: true }).last()).toBeVisible();
  await expect(page.getByRole("button", { name: "加载更早消息" })).toHaveCount(0);
});

test("支付回调币种不匹配时不发放权益", async ({ context, request }) => {
  const end = new Date(Date.now() + 86400000).toISOString();
  await seed(request, {
    tables: { builds: [{ id: "b1", user_id: ids.alice, run_id: "r1", store_id: "store_000001", status: "success" }] },
    cloud: { stores: [{ store_id: "store_000001", service_status: "active", is_write_allowed: true,
      service_end_at: end, delete_at: new Date(Date.now() + 15 * 86400000).toISOString() }] },
  });
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId: "store_000001", renewId: "30d" } });
  expect(created.status()).toBe(200);
  const { paypalOrderId } = await created.json();
  const event = { event_type: "PAYMENT.CAPTURE.COMPLETED", resource: {
    id: "CAPTURE-" + paypalOrderId, amount: { currency_code: "EUR", value: "49.00" },
    supplementary_data: { related_ids: { order_id: paypalOrderId } },
  } };
  const result = await request.post("/api/paypal/webhook", { data: event, headers: { "paypal-transmission-sig": "fixture-valid" } });
  expect(result.status()).toBe(500);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
});
