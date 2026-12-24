import { test, expect } from "@playwright/test";
import { ids, reset, seed, signIn, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));
test("隔离账户访问状态接口时验证商户归属", async ({ context, request }) => {
  await seed(request, {
    tables: { builds: [{ id: "b1", user_id: ids.alice, run_id: "run1", store_id: "store_000001", status: "success" }] },
    cloud: { stores: [{ store_id: "store_000001", service_status: "active", service_end_at: "2099-01-01T00:00:00Z" }] },
  });
  const url = "/api/cloud-renewal-status?storeId=store_000001";
  expect((await context.request.get(url)).status()).toBe(401);
  await signIn(context, "bob");
  expect((await context.request.get(url)).status()).toBe(403);
  await context.clearCookies();
  await signIn(context, "alice");
  expect((await context.request.get(url)).status()).toBe(200);
  expect((await state(request)).calls.some((c: { path: string }) => c.path === "/rest/v1/builds")).toBeTruthy();
});
