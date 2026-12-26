import { test, expect } from "@playwright/test";
import { fault, reset, seed, signIn } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("后台按套餐统计账号、期间和收入，刷新失败后可恢复", async ({ page, context, request }) => {
  const day = 86400000;
  const now = Date.now();
  const today = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000;
  const order = (id: string, user: string, plan: string | null, time: number, cents: number, status = "processed") => ({
    id, user_id: user, store_id: "store-" + user, order_kind: "renew_cloud", renew_id: plan,
    status, amount_total: cents, currency: "usd", paid_at: new Date(time).toISOString(),
    processed_at: null, created_at: new Date(time).toISOString(),
  });
  const orders = [
    order("1", "a", "30d", today, 4900), order("2", "a", "30d", today, 4900),
    order("3", "b", "90d", today, 13900), order("4", "c", "30d", today - 8 * day, 4900),
    order("5", "a", "90d", today - 35 * day, 13900), order("6", "b", "180d", today - day, 26900),
    order("7", "d", "180d", today, 26900, "refunded"),
    order("8", "e", null, today, 500), { ...order("9", "f", "30d", today, 9900), order_kind: "generate_app" },
  ];
  await seed(request, { tables: { web_stripe_orders: orders } });
  expect((await request.get("/api/admin/business")).status()).toBe(401);
  await signIn(context, "admin");
  const response = await context.request.get("/api/admin/business");
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.renewalPlans).toEqual({
    "30d": { accounts: { today: 1, "7d": 1, "30d": 2, all: 2 }, revenue: { USD: 14700 } },
    "90d": { accounts: { today: 1, "7d": 1, "30d": 1, all: 2 }, revenue: { USD: 27800 } },
    "180d": { accounts: { today: 0, "7d": 1, "30d": 1, all: 1 }, revenue: { USD: 26900 } },
  });
  expect(body.periods.all.renewalOrders).toBe(7);
  expect(body.periods.all.revenue).toEqual({ USD: 69900 });
  await page.goto("/admin");
  const section = page.getByRole("region", { name: "云端续费套餐统计" });
  await expect(section).toBeVisible();
  const row = (name: string) => section.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
  await expect(row("30 天").getByRole("cell")).toHaveText(["1", "1", "2", "2", "$147.00"]);
  await expect(row("90 天").getByRole("cell")).toHaveText(["1", "1", "1", "2", "$278.00"]);
  await expect(row("180 天").getByRole("cell")).toHaveText(["0", "1", "1", "1", "$269.00"]);
  for (const width of [320, 360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const table = section.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveCount(6);
    await expect(table.getByRole("columnheader").first()).toHaveCSS("font-size", "12px");
    const gaps = await table.getByRole("columnheader").evaluateAll(headers => {
      const bounds = headers.map(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect();
      });
      return bounds.slice(1).map((box, index) => box.left - bounds[index].right);
    });
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(12);
    await expect(row("30 天").getByRole("cell").first()).toHaveCSS("font-size", "14px");
    await expect.poll(() => table.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect.poll(() => section.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(row("30 天").getByRole("cell").last()).toBeVisible();
  }
  await fault(request, "GET /rest/v1/web_stripe_orders");
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "统计数据加载失败" })).toBeVisible();
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByText("统计数据加载失败，请稍后重试。")).toHaveCount(0);
  await expect(row("30 天").getByRole("cell")).toHaveText(["1", "1", "2", "2", "$147.00"]);
});

test("没有续费订单时展示三个套餐的零值", async ({ page, context }) => {
  await signIn(context, "admin");
  await page.goto("/admin");
  const section = page.getByRole("region", { name: "云端续费套餐统计" });
  for (const name of ["30 天", "90 天", "180 天"]) {
    const row = section.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
    await expect(row.getByRole("cell")).toHaveText(["0", "0", "0", "0", "$0.00"]);
  }
});
