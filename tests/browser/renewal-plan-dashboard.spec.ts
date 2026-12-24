import { test, expect } from "@playwright/test";

const summary = {
  visitorSessions: 0, pageViews: 0, newMerchants: 0, generatedHubs: 0, renewalOrders: 0,
  revenue: {}, acquisition: [0, 0, 0, 0], trialMerchants: 0, firstRenewedMerchants: 0,
};
const data = {
  ok: true, generatedAt: "2026-12-24T10:00:00Z",
  periods: { today: summary, "7d": summary, "30d": summary, all: summary },
  cloud: { trial: 0, active: 0, expired: 0, deleted: 0, unknown: 0, expiring: 0 },
  cloudAvailable: true, merchants: [],
  renewalPlans: {
    "30d": { accounts: { today: 1, "7d": 2, "30d": 3, all: 4 }, revenue: { USD: 19600 } },
    "90d": { accounts: { today: 0, "7d": 0, "30d": 1, all: 2 }, revenue: { USD: 27800 } },
    "180d": { accounts: { today: 0, "7d": 0, "30d": 0, all: 0 }, revenue: {} },
  },
};

test("运营总览展示套餐人数和收入，保留后台栏目并支持刷新", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/admin/business", route => {
    requests++;
    return route.fulfill({ json: data });
  });
  await page.goto("/admin");
  await expect(page.getByText("查看商家增长、云服务和续费情况")).toHaveCount(0);
  const section = page.getByRole("region", { name: "云端续费套餐统计" });
  await expect(section).toBeVisible();
  const row30 = section.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "30 天", exact: true }) });
  await expect(row30.getByRole("cell")).toHaveText(["1", "2", "3", "4", "$196.00"]);
  await expect(section.getByRole("row", { name: /90 天/ })).toContainText("$278.00");
  await expect(section.getByRole("row", { name: /180 天/ })).toContainText("$0.00");
  await page.getByRole("button", { name: "刷新" }).click();
  await expect.poll(() => requests).toBe(2);
  await page.getByRole("button", { name: "商家记录" }).click();
  await expect(page.getByRole("heading", { name: "商家记录" })).toBeVisible();
  await page.getByRole("button", { name: "运营总览" }).click();
  await expect(section).toBeVisible();
});
