import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { fault, ids, reset, seed, session, state } from "../fixtures/integration";

const bearer = (name: "alice" | "bob") => ({ Authorization: "Bearer " + session(name).access_token });
const storeId = "store_000001";
const cron = { Authorization: "Bearer fixture-cron-secret" };
const secret = { "x-api-secret": "fixture-api-secret" };
const now = () => new Date().toISOString();
function shop() {
  return { store_id: storeId, service_status: "active", plan_type: "free",
    service_end_at: new Date(Date.now()+10*86400000).toISOString(), delete_at: new Date(Date.now()+24*86400000).toISOString() };
}
async function setup(request: any) {
  await seed(request, { tables: { builds: [{ id: "b1", user_id: ids.alice, run_id: "r1", store_id: storeId,
    app_name: "Alice shop", status: "success", plan: "free", created_at: now() }] },
    cloud: { stores: [shop()], store_pwa_profiles: [{ store_id: storeId, display_logo_url: "https://example.test/logo.png" }],
      store_memberships: [{ store_id: storeId, auth_user_id: ids.alice, is_active: true }] } });
}
test.beforeEach(async ({ request }) => reset(request));

test("移动商家列表授权、分页与创建图片校验", async ({ request }) => {
  await setup(request);
  expect((await request.get("/api/mobile/shops")).status()).toBe(401);
  expect((await request.get("/api/mobile/shops?limit=31", { headers: bearer("alice") })).status()).toBe(400);
  const list = await (await request.get("/api/mobile/shops?limit=1", { headers: bearer("alice") })).json();
  expect(list.items).toMatchObject([{ id: storeId, name: "Alice shop", status: "active", logo: "https://example.test/logo.png" }]);
  expect((await (await request.get("/api/mobile/shops", { headers: bearer("bob") })).json()).items).toEqual([]);
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "green" } }).png().toBuffer();
  const form = { name: "New shop", email: "alice@example.test", password: "password123",
    logo: { name: "logo.png", mimeType: "image/png", buffer: png } };
  await seed(request, { counter: 1 });
  expect((await request.post("/api/mobile/shops", { headers: bearer("alice"), multipart: { ...form, email: "bob@example.test" } })).status()).toBe(400);
  expect((await request.post("/api/mobile/shops", { headers: bearer("alice"), multipart: { ...form, password: "123" } })).status()).toBe(400);
  expect((await request.post("/api/mobile/shops", { headers: bearer("alice"), multipart: { ...form,
    logo: { name: "bad.png", mimeType: "image/png", buffer: Buffer.from("not an image") } } })).status()).toBe(400);
  const created = await request.post("/api/mobile/shops", { headers: bearer("alice"), multipart: form });
  expect(created.status()).toBe(200);
  expect((await created.json()).storeId).toBeTruthy();
  expect((await (await request.get("/api/mobile/shops", { headers: bearer("alice") })).json()).items).toHaveLength(2);
  const first = await (await request.get("/api/mobile/shops?limit=1", { headers: bearer("alice") })).json();
  expect(first.items).toHaveLength(1);
  expect(first.nextOffset).toBe(1);
  const second = await (await request.get("/api/mobile/shops?limit=1&offset=" + first.nextOffset, { headers: bearer("alice") })).json();
  expect(second.items).toHaveLength(1);
  expect(second.items[0].id).not.toBe(first.items[0].id);
  expect(second.nextOffset).toBeNull();
});

test("商家续费报价、权限、状态与回跳", async ({ request }) => {
  await setup(request);
  const url = "/api/merchant-cloud-renewal";
  const post = (name: "alice" | "bob", data: object) => request.post(url, { headers: bearer(name), data });
  expect((await request.fetch(url, { method: "OPTIONS" })).status()).toBe(204);
  expect((await request.get(url)).status()).toBe(200);
  expect((await post("bob", { action: "quote", storeId })).status()).toBe(403);
  const quote = await (await post("alice", { action: "quote", storeId })).json();
  expect(quote.periods.map((p: any) => p.amountCents)).toEqual([4900, 13900, 26900]);
  const checkout = await post("alice", { action: "checkout", storeId, renewId: "30d" });
  expect(checkout.status()).toBe(200);
  const { orderId } = await checkout.json();
  expect((await post("bob", { action: "status", storeId, orderId })).status()).toBe(403);
  expect(await (await post("alice", { action: "status", storeId, orderId })).json()).toMatchObject({ status: "checkout_created" });
  const s = await state(request);
  s.paypal["PAYPAL-1"].status = "APPROVED";
  await seed(request, { paypal: s.paypal });
  expect(await (await post("alice", { action: "status", storeId, orderId })).json()).toMatchObject({ status: "processed" });
  const cancel = await request.get("/api/merchant-cloud-renewal/return?canceled=1");
  expect(await cancel.text()).toContain("Payment was canceled");
  expect(await (await request.get("/api/merchant-cloud-renewal/return?token=PAYPAL-1")).text()).toContain("Cloud renewal is complete");
  expect(await (await request.get("/api/merchant-cloud-renewal/return?token=missing")).text()).toContain("Unable to confirm payment");
});

test("维护任务拒绝无密钥、失败可重试，完成回调重复不重复释放", async ({ request }) => {
  expect((await request.get("/api/cloud-lifecycle")).status()).toBe(401);
  expect((await request.get("/api/cloud-lifecycle", { headers: cron })).status()).toBe(200);
  await fault(request, "POST /rest/v1/rpc/ndjc_claim_cleanup");
  expect((await request.get("/api/cloud-lifecycle", { headers: cron })).status()).toBe(503);
  expect((await request.get("/api/cloud-lifecycle", { headers: cron })).status()).toBe(200);
  expect((await request.get("/api/firebase/cleanup-deleted-stores")).status()).toBe(401);
  expect((await request.get("/api/firebase/cleanup-deleted-stores", { headers: cron })).status()).toBe(200);
  await seed(request, { tables: { firebase_app_allocations: [{ store_id: storeId, firebase_project_id: "project", allocation_status: "cleanup_queued" }],
    firebase_project_pool: [{ project_id: "project", active_count: 2, app_limit: 2, status: "full" }] } });
  const path = "/api/firebase/mark-delete-complete";
  expect((await request.post(path, { data: { storeId } })).status()).toBe(401);
  expect((await request.post(path, { headers: secret, data: {} })).status()).toBe(400);
  expect((await request.post(path, { headers: secret, data: { storeId } })).status()).toBe(200);
  expect((await request.post(path, { headers: secret, data: { storeId } })).status()).toBe(200);
  expect((await state(request)).tables.firebase_project_pool[0].active_count).toBe(1);
});

test("访问来源与互动统计校验、写入和失败恢复", async ({ request }) => {
  expect((await request.post("/api/track-page-view", { data: {} })).status()).toBe(400);
  expect((await request.post("/api/track-page-view", { data: { sessionId: "s1", pagePath: "/privacy" } })).status()).toBe(200);
  expect((await request.post("/api/track-acquisition", { data: {} })).status()).toBe(400);
  const acquisition = { sessionId: "s1", landingPath: "/", utmSource: "search" };
  expect((await request.post("/api/track-acquisition", { data: acquisition })).status()).toBe(200);
  expect((await request.post("/api/track-acquisition", { data: { ...acquisition, utmCampaign: "test" } })).status()).toBe(200);
  const dishId = "11111111-1111-4111-8111-111111111111";
  for (const action of ["dish_view", "dish_click"])
    expect((await request.post("/api/track-content-engagement", { data: { storeId, action, dishId } })).status()).toBe(200);
  expect((await request.post("/api/track-content-engagement", { data: { storeId, action: "announcement_view", announcementId: "a1" } })).status()).toBe(200);
  expect((await request.post("/api/track-content-engagement", { data: { storeId, action: "dish_view", dishId: "bad" } })).status()).toBe(400);
  await fault(request, "POST /rest/v1/page_view_logs");
  expect((await request.post("/api/track-page-view", { data: { sessionId: "s1", pagePath: "/" } })).status()).toBe(500);
  const s = await state(request);
  expect(s.tables.user_acquisition_logs).toHaveLength(1);
  expect(s.tables.user_acquisition_logs[0].utm_campaign).toBe("test");
  expect(s.tables.page_view_logs).toHaveLength(1);
});

test("生命周期保留续费占用，存储清理失败后可重试且不影响其他商户", async ({ request }) => {
  const expired = new Date(Date.now()-86400000).toISOString();
  await seed(request, { tables: { web_stripe_orders: [{ id: "missing-order", status: "manual_review_required" }] }, cloud: {
    stores: [
      { ...shop(), store_id: "expired", service_end_at: expired, delete_at: expired },
      { ...shop(), store_id: "held", service_end_at: expired, delete_at: expired },
      { ...shop(), store_id: "readonly", service_end_at: expired },
    ],
    ndjc_renewal_holds: [{ store_id: "held", order_id: "missing-order" }],
    storage_objects: [{ bucket_id: "store-images", object_name: "expired/logo.png" },
      { bucket_id: "store-images", object_name: "held/logo.png" }],
  } });
  // The held store remains protected while storage cleanup for the other store fails.
  await fault(request, "DELETE /storage/v1/object/store-images");
  expect((await request.get("/api/cloud-lifecycle", { headers: cron })).status()).toBe(503);
  let s = await state(request);
  expect(s.cloud.stores.find((x: any) => x.store_id === "expired").service_status).toBe("read_only");
  expect(s.cloud.stores.find((x: any) => x.store_id === "readonly").service_status).toBe("read_only");
  expect(s.cloud.storage_objects).toHaveLength(2);
  const result = await request.get("/api/cloud-lifecycle", { headers: cron });
  expect(result.status()).toBe(200);
  s = await state(request);
  expect(s.cloud.stores.find((x: any) => x.store_id === "expired").service_status).toBe("deleted");
  expect(s.cloud.stores.find((x: any) => x.store_id === "held").service_status).not.toBe("deleted");
  expect(s.cloud.storage_objects).toEqual([{ bucket_id: "store-images", object_name: "held/logo.png" }]);
  expect((await (await request.get("/api/cloud-lifecycle", { headers: cron })).json()).cleaned).toBe(0);
});
