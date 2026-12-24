import { test, expect } from "@playwright/test";
import { reset, signIn, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));
test("Google 登录发起、回调建立会话并返回目标页面", async ({ page, context, request }) => {
  let authorize = "";
  await page.route("**/auth/v1/authorize?*", async route => {
    authorize = route.request().url();
    await route.fulfill({ contentType: "text/html", body: "<p>Fixture Google approval</p>" });
  });
  await page.goto("/builder");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect.poll(() => authorize).not.toBe("");
  const url = new URL(authorize);
  expect(url.searchParams.get("provider")).toBe("google");
  expect(url.searchParams.get("redirect_to")).toContain("/auth/callback?next=%2Fbuilder");
  const callback = await context.request.get("/auth/callback?code=fixture-alice&next=%2Fbuilder", { maxRedirects: 0 });
  expect(callback.status()).toBe(307);
  expect(new URL(callback.headers().location).pathname).toBe("/builder");
  await page.goto("/builder");
  await expect(page).toHaveURL(/\/builder$/);
  await expect(page.getByPlaceholder("Sign in to set your email")).toHaveValue("alice@example.test");
  expect((await state(request)).tables.user_operation_logs.some((x: any) => x.event_name === "login_success")).toBeTruthy();
});
test("退出登录后受保护接口拒绝访问", async ({ page, context }) => {
  await signIn(context, "alice");
  await page.goto("/");
  await page.getByTitle("alice@example.test").click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect((await context.request.get("/api/build-list")).status()).toBe(401);
});
test("回调缺少授权码返回首页", async ({ page }) => {
  await page.goto("/auth/callback?next=https%3A%2F%2Fexample.test");
  await expect(page).toHaveURL(/localhost:3201\/$/);
});

test("未登录历史页要求登录且不返回账户数据", async ({ page, request }) => {
  await page.goto("/history");
  await expect(page.getByRole("button", { name: "Sign in", exact: true }).first()).toBeVisible();
  expect((await request.get("/api/build-list")).status()).toBe(401);
  await expect(page.getByText("No customer hubs yet")).toHaveCount(0);
});
