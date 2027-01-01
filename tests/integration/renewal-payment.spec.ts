import { test, expect } from "@playwright/test";
import { ids, reset, seed, signIn, state, fault, session } from "../fixtures/integration";

const storeId = "store_000001";
const orderId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const end = new Date(Date.now() + 10 * 86400000).toISOString();
function store() {
  return { store_id: storeId, service_status: "active", is_write_allowed: true,
    service_end_at: end, delete_at: new Date(Date.now() + 24 * 86400000).toISOString() };
}
function paidPaypal(systemId: string, amount = "49.00") {
  return { "PAYPAL-1": { id: "PAYPAL-1", status: "COMPLETED", purchase_units: [{
    reference_id: systemId, custom_id: systemId, amount: { currency_code: "USD", value: amount },
    payments: { captures: [{ id: "CAPTURE-PAYPAL-1", status: "COMPLETED",
      create_time: new Date().toISOString(), amount: { currency_code: "USD", value: amount } }] },
  }] } };
}
async function setup(request: any) {
  await seed(request, { tables: { builds: [{ id: "build-1", user_id: ids.alice, store_id: storeId,
    run_id: "run-1", app_name: "Alice Shop", status: "success", plan: "free" }] }, cloud: { stores: [store()] } });
}
test.beforeEach(async ({ request }) => reset(request));

test("续费从页面付款返回，权益只延长一次且订单归属受保护", async ({ page, context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  await context.route("https://paypal.example.test/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<h1>PayPal approval</h1>" }));
  await page.goto("/renew-cloud?storeId=" + storeId + "&appName=Alice%20Shop&renewId=30d");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: /Continue with PayPal/ }).click();
  const popup = await popupPromise;
  await expect(popup.getByRole("heading", { name: "PayPal approval" })).toBeVisible();
  await popup.close();
  let s = await state(request);
  const paypal = s.paypal["PAYPAL-1"];
  expect(paypal.purchase_units[0].amount).toEqual({ currency_code: "USD", value: "49.00" });
  const capture = { paypalOrderId: paypal.id, expectedKind: "renew_cloud" };
  expect((await request.post("/api/paypal/capture-order", { data: capture })).status()).toBe(401);
  const bob = await context.browser()!.newContext({ baseURL: "http://localhost:3201" });
  await signIn(bob, "bob");
  expect((await bob.request.post("/api/paypal/capture-order", { data: capture })).status()).toBe(404);
  await bob.close();
  expect((await context.request.post("/api/paypal/capture-order", { data: { ...capture, expectedKind: "generate_app" } })).status()).toBe(400);
  expect((await context.request.post("/api/paypal/capture-order", { data: capture })).status()).toBe(409);
  paypal.status = "APPROVED";
  await seed(request, { paypal: s.paypal });
  await page.goto("/renew-cloud?paypalSuccess=1&token=" + paypal.id + "&renewId=30d&storeId=" + storeId);
  await expect(page).toHaveURL(/renewed=1/, { timeout: 20000 });
  s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("processed");
  expect(Date.parse(s.cloud.stores[0].service_end_at) - Date.parse(end)).toBe(30 * 86400000);
  const newEnd = s.cloud.stores[0].service_end_at;
  expect((await context.request.post("/api/paypal/capture-order", { data: capture })).status()).toBe(200);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(newEnd);
});

test("续费拒绝未登录、越权、无效期限和重复订单", async ({ context, request }) => {
  await setup(request);
  const data = { storeId, renewId: "30d" };
  expect((await request.post("/api/paypal/create-renew-order", { data })).status()).toBe(401);
  await signIn(context, "bob");
  expect((await context.request.post("/api/paypal/create-renew-order", { data })).status()).toBe(403);
  await context.clearCookies();
  await signIn(context, "alice");
  expect((await context.request.post("/api/paypal/create-renew-order", { data: { ...data, renewId: "1d" } })).status()).toBe(400);
  const first = await context.request.post("/api/paypal/create-renew-order", { data });
  expect(first.status()).toBe(200);
  const second = await context.request.post("/api/paypal/create-renew-order", { data });
  expect(second.status()).toBe(200);
  expect((await second.json()).paypalOrderId).toBe((await first.json()).paypalOrderId);
  expect((await context.request.post("/api/paypal/create-renew-order", { data: { ...data, renewId: "90d" } })).status()).toBe(409);
});

test("支付金额异常与服务失败不会发放权益，签名无效的回调被拒绝", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  expect(created.status()).toBe(200);
  let s = await state(request);
  const p = s.paypal["PAYPAL-1"];
  p.status = "COMPLETED";
  p.purchase_units[0].payments = { captures: [{ id: "CAPTURE-PAYPAL-1", status: "COMPLETED", amount: { currency_code: "USD", value: "1.00" } }] };
  await seed(request, { paypal: s.paypal });
  expect((await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId: p.id } })).status()).toBe(500);
  const event = { event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: "CAPTURE-PAYPAL-1",
    amount: { currency_code: "USD", value: "49.00" }, supplementary_data: { related_ids: { order_id: p.id } } } };
  expect((await request.post("/api/paypal/webhook", { data: event })).status()).toBe(400);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  await fault(request, "POST /__paypal/v1/oauth2/token");
  expect((await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "90d" } })).status()).toBe(409);
});

test("管理员退款与已发放权益保护", async ({ context, request }) => {
  await setup(request);
  const s = await state(request);
  const paypal = paidPaypal(orderId);
  const order = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId, renew_id: "30d",
    status: "manual_review_required", compensation_status: "manual_review_required", paid_at: new Date().toISOString(),
    amount_total: 4900, currency: "usd", price_id: "paypal:renew_cloud:30d", stripe_session_id: "PAYPAL-1", stripe_payment_intent_id: "CAPTURE-PAYPAL-1",
    updated_at: new Date().toISOString() };
  await seed(request, { paypal, tables: { ...s.tables, web_stripe_orders: [order] } });
  const data = { orderId, action: "start", reason: "Unable to fulfill" };
  await signIn(context, "alice");
  expect((await context.request.post("/api/admin/orders/refund", { data })).status()).toBe(403);
  await context.clearCookies();
  await signIn(context, "admin");
  const result = await context.request.post("/api/admin/orders/refund", { data });
  expect(await result.json()).toMatchObject({ ok: true, status: "refunded" });
  expect((await state(request)).tables.web_stripe_orders[0].status).toBe("refunded");
  expect((await context.request.post("/api/admin/orders/refund", { data: { orderId, action: "reconcile" } })).status()).toBe(200);
  await seed(request, { tables: { web_stripe_orders: [{ ...order, renewal_applied_at: new Date().toISOString() }] } });
  expect((await context.request.post("/api/admin/orders/refund", { data })).status()).toBe(409);
});

test("有效支付回调重放只发放一次，金额不匹配拒绝处理", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "90d" } });
  expect(created.status()).toBe(200);
  const { paypalOrderId } = await created.json();
  const event = { id: "EVENT-1", event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: { id: "CAPTURE-" + paypalOrderId, amount: { currency_code: "USD", value: "1.00" },
      supplementary_data: { related_ids: { order_id: paypalOrderId } } } };
  const headers = { "paypal-transmission-sig": "fixture-valid" };
  expect((await request.post("/api/paypal/webhook", { data: event, headers })).status()).toBe(500);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  event.resource.amount.value = "139.00";
  const snapshot = await state(request);
  const provider = snapshot.paypal[paypalOrderId];
  provider.status = "COMPLETED";
  provider.purchase_units[0].payments = { captures: [{ id: event.resource.id, status: "COMPLETED",
    create_time: new Date().toISOString(), amount: { ...event.resource.amount } }] };
  await seed(request, { paypal: snapshot.paypal });
  expect((await request.post("/api/paypal/webhook", { data: event, headers })).status()).toBe(200);
  const first = await state(request);
  expect(first.tables.web_stripe_orders[0].status).toBe("processed");
  expect(Date.parse(first.cloud.stores[0].service_end_at) - Date.parse(end)).toBe(90 * 86400000);
  expect((await request.post("/api/paypal/webhook", { data: event, headers })).status()).toBe(200);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(first.cloud.stores[0].service_end_at);
});

test("支付服务失败和商户删除后禁止创建续费", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  await fault(request, "POST /__paypal/v1/oauth2/token");
  const data = { storeId, renewId: "30d" };
  expect((await context.request.post("/api/paypal/create-renew-order", { data })).status()).toBe(500);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  await seed(request, { cloud: { stores: [{ ...store(), service_status: "deleted" }] } });
  expect((await context.request.post("/api/paypal/create-renew-order", { data })).ok()).toBeFalsy();
});

test("历史 Stripe 回调校验签名与订单元数据，补偿任务保护超时订单", async ({ request }) => {
  const { createHmac } = await import("node:crypto");
  const old = new Date(Date.now() - 3600000).toISOString();
  await seed(request, { tables: { web_stripe_orders: [{
    id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    renew_id: "30d", stripe_session_id: "cs_legacy", status: "processing", updated_at: old,
  }] } });
  const event = { id: "evt_fixture", type: "checkout.session.completed", data: { object: {
    id: "cs_legacy", mode: "payment", payment_status: "paid",
    metadata: { orderId, userId: ids.bob, kind: "renew_cloud" },
  } } };
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now()/1000);
  const sig = createHmac("sha256", "whsec_fixture").update(t + "." + payload).digest("hex");
  const webhook = (signature: string) => request.post("/api/stripe/webhook", {
    headers: { "stripe-signature": signature, "content-type": "application/json" }, data: payload });
  expect((await webhook("t=" + t + ",v1=invalid")).status()).toBe(500);
  expect((await webhook("t=" + t + ",v1=" + sig)).status()).toBe(500);
  expect((await state(request)).tables.web_stripe_orders[0].status).toBe("processing");
  expect((await request.get("/api/stripe/compensate")).status()).toBe(401);
  const recovery = await request.get("/api/stripe/compensate", { headers: { Authorization: "Bearer fixture-cron-secret" } });
  expect(recovery.status()).toBe(200);
  expect((await state(request)).tables.web_stripe_orders[0].status).toBe("manual_review_required");
});

test("付款重试遇到退款或已发放标记时不领取订单", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "admin");
  const base = {
    id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    renew_id: "30d", status: "manual_review_required", compensation_status: "manual_review_required",
    paid_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    price_id: "paypal:renew_cloud:30d", stripe_payment_intent_id: "CAPTURE-1",
    amount_total: 4900, currency: "usd",
  };
  for (const marker of ["refund_started_at", "provider_refund_id", "stripe_refund_id", "build_started_at"]) {
    await seed(request, { tables: { web_stripe_orders: [{ ...base, [marker]: "present" }] } });
    const response = await context.request.post("/api/admin/orders/retry", { data: { orderId } });
    expect(response.status()).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, status: "skipped" });
    expect((await state(request)).tables.web_stripe_orders[0].status).toBe("manual_review_required");
    expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  }
});

test("支付后台在退款响应丢失后核对并完成退款", async ({ page, context, request }) => {
  await setup(request);
  const s = await state(request);
  const paypal = paidPaypal(orderId);
  const now = new Date().toISOString();
  const order = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId, renew_id: "30d",
    status: "manual_review_required", compensation_status: "manual_review_required", paid_at: now,
    amount_total: 4900, currency: "usd", price_id: "paypal:renew_cloud:30d",
    stripe_session_id: "PAYPAL-1", stripe_payment_intent_id: "CAPTURE-PAYPAL-1", created_at: now, updated_at: now };
  await seed(request, { paypal, tables: { ...s.tables, web_stripe_orders: [order] } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  await page.getByRole("button", { name: "申请退款" }).click();
  await page.getByRole("textbox", { name: "退款原因" }).fill("Unable to fulfill");
  await fault(request, "POST /__paypal/v2/payments/captures/CAPTURE-PAYPAL-1/refund");
  await page.getByRole("button", { name: "确认退款" }).click();
  await expect(page.getByRole("dialog").getByRole("alert").filter({ hasText: "退款结果待核对" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("button", { name: "核对 PayPal 退款" })).toBeVisible();
  expect((await state(request)).tables.web_stripe_orders[0].status).toBe("refund_pending");
  await page.getByRole("button", { name: "核对 PayPal 退款" }).click();
  await page.getByRole("checkbox", { name: /我已在 PayPal 确认/ }).check();
  const snapshot = await state(request);
  snapshot.tables.web_stripe_orders[0].refund_submit_lease_until = new Date(Date.now()-300000).toISOString();
  snapshot.tables.web_stripe_orders[0].refund_last_attempt_at = new Date(Date.now()-300000).toISOString();
  await seed(request, { tables: snapshot.tables });
  await page.getByRole("button", { name: "确认核对" }).click();
  await expect(page.getByRole("status").filter({ hasText: "退款已完成" })).toBeVisible();
  await page.getByRole("button", { name: "已退款", exact: true }).click();
  await expect(page.getByText("云端续费", { exact: true })).toBeVisible();
  const final = await state(request);
  expect(final.tables.web_stripe_orders[0].status).toBe("refunded");
  expect(final.cloud.stores[0].service_end_at).toBe(end);
  expect(Object.keys(final.refunds || {})).toHaveLength(1);
});

test("并发创建续费只保留一笔，付款按订单保存的报价核对", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } })));
  expect(results.every(r => [200, 409].includes(r.status()))).toBe(true);
  expect(results.some(r => r.status() === 200)).toBe(true);
  const s = await state(request);
  expect(s.tables.web_stripe_orders).toHaveLength(1);
  const order = s.tables.web_stripe_orders[0];
  expect(order.amount_total).toBe(4900);
  const paypal = s.paypal["PAYPAL-1"];
  // Simulate a checkout created before a price change.
  order.amount_total = order.amount_subtotal = 3900;
  paypal.purchase_units[0].amount.value = "39.00";
  paypal.status = "APPROVED";
  await seed(request, { tables: s.tables, paypal: s.paypal });
  const response = await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId: paypal.id } });
  expect(await response.json()).toMatchObject({ ok: true, processed: true });
  expect((await state(request)).tables.web_stripe_orders[0].amount_total).toBe(3900);
});

test("扣款响应丢失后恢复任务核对并只发放一次", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  const { paypalOrderId } = await created.json();
  const s = await state(request);
  const order = s.tables.web_stripe_orders[0];
  const provider = s.paypal[paypalOrderId];
  provider.status = "COMPLETED";
  provider.purchase_units[0].payments = { captures: [{ id: "CAPTURE-" + paypalOrderId,
    status: "COMPLETED", amount: { currency_code: "USD", value: "49.00" } }] };
  order.capture_attempted_at = order.next_capture_check_at = new Date(Date.now() - 6 * 60000).toISOString();
  await seed(request, { tables: s.tables, paypal: s.paypal });
  const recover = () => request.get("/api/stripe/compensate", { headers: { Authorization: "Bearer fixture-cron-secret" } });
  expect((await recover()).status()).toBe(200);
  let result = await state(request);
  expect(result.tables.web_stripe_orders[0].status).toBe("processed");
  const renewed = result.cloud.stores[0].service_end_at;
  expect(Date.parse(renewed) - Date.parse(end)).toBe(30 * 86400000);
  expect((await recover()).status()).toBe(200);
  result = await state(request);
  expect(result.cloud.stores[0].service_end_at).toBe(renewed);
});

test("已发放订单只补写状态，后台禁止退款且不重复发放", async ({ page, context, request }) => {
  await setup(request);
  const order = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    renew_id: "30d", status: "manual_review_required", compensation_status: "manual_review_required",
    paid_at: new Date().toISOString(), renewal_applied_at: new Date().toISOString(),
    price_id: "paypal:renew_cloud:30d", stripe_payment_intent_id: "CAPTURE-1",
    amount_total: 4900, currency: "usd", updated_at: new Date().toISOString() };
  await seed(request, { tables: { web_stripe_orders: [order] } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "支付处理" }).click();
  await expect(page.getByRole("button", { name: "申请退款" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "手动续期" })).toBeDisabled();
  await page.getByRole("button", { name: "补写完成状态" }).click();
  await page.getByRole("button", { name: "确认处理" }).click();
  await expect(page.getByRole("status").filter({ hasText: "订单处理完成" })).toBeVisible();
  const result = await state(request);
  expect(result.tables.web_stripe_orders[0]).toMatchObject({ status: "processed", compensation_status: "none" });
  expect(result.cloud.stores[0].service_end_at).toBe(end);
  expect(result.calls.filter((c: any) => c.path.includes("/rpc/apply_cloud_renewal"))).toHaveLength(0);
});

test("发放失败显示处理中，定时重试成功后只延长一次", async ({ page, context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  const { paypalOrderId } = await created.json();
  const s = await state(request);
  s.paypal[paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: s.paypal });
  await fault(request, "POST /rest/v1/rpc/apply_cloud_renewal");
  await page.goto("/renew-cloud?paypalSuccess=1&token=" + paypalOrderId + "&renewId=30d&storeId=" + storeId);
  await expect(page.getByText("Payment is being processed. Please refresh this page shortly.")).toBeVisible();
  expect(page.url()).not.toContain("renewed=1");
  const failed = await state(request);
  expect(failed.tables.web_stripe_orders[0].compensation_status).toBe("pending_retry");
  expect(failed.cloud.stores[0].service_end_at).toBe(end);
  failed.tables.web_stripe_orders[0].next_retry_at = new Date(Date.now() - 60000).toISOString();
  await seed(request, { tables: failed.tables });
  expect((await request.get("/api/stripe/compensate", { headers: { Authorization: "Bearer fixture-cron-secret" } })).status()).toBe(200);
  const completed = await state(request);
  expect(completed.tables.web_stripe_orders[0]).toMatchObject({ status: "processed", compensation_status: "none" });
  expect(Date.parse(completed.cloud.stores[0].service_end_at) - Date.parse(end)).toBe(30 * 86400000);
});

test("管理员手动重试失败后可再次处理，不能重复发放或退款", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  expect(created.status()).toBe(200);
  const s = await state(request);
  const order = s.tables.web_stripe_orders[0];
  Object.assign(order, { status: "manual_review_required", compensation_status: "manual_review_required",
    paid_at: new Date().toISOString(), stripe_payment_intent_id: "CAPTURE-1" });
  const retryOrderId = order.id;
  await seed(request, { tables: s.tables });
  await context.clearCookies();
  await signIn(context, "admin");
  await fault(request, "POST /rest/v1/rpc/apply_cloud_renewal");
  const retry = () => context.request.post("/api/admin/orders/retry", { data: { orderId: retryOrderId } });
  expect(await (await retry()).json()).toMatchObject({ status: "manual_review_required" });
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  expect(await (await retry()).json()).toMatchObject({ status: "processed" });
  const completed = await state(request);
  expect(Date.parse(completed.cloud.stores[0].service_end_at) - Date.parse(end)).toBe(30 * 86400000);
  expect((await retry()).status()).toBe(200);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(completed.cloud.stores[0].service_end_at);
  expect((await context.request.post("/api/admin/orders/refund", { data: { orderId: retryOrderId, action: "start", reason: "test" } })).status()).toBe(409);
});

test("PWA 续费归属、后台来源筛选与 PayPal 外部退款同步", async ({ context, request }) => {
  await setup(request);
  const initial = await state(request);
  await seed(request, { cloud: { ...initial.cloud,
    stores: [{ ...store(), is_write_allowed: true }],
    store_memberships: [{ store_id: storeId, auth_user_id: ids.alice, is_active: true }],
    store_pwa_profiles: [{ store_id: storeId, app_name: "Alice Shop" }] } });
  const headers = { Authorization: "Bearer " + session("alice").access_token };
  const post = (data: object) => request.post("/api/merchant-cloud-renewal", { data: { storeId, ...data }, headers });
  expect((await post({ action: "quote" })).status()).toBe(200);
  expect((await post({ action: "checkout", renewId: "30d", expectedAmount: "1", expectedCurrency: "USD" })).status()).toBe(409);
  const checkout = await (await post({ action: "checkout", renewId: "30d" })).json();
  expect(checkout.ok).toBe(true);
  let snapshot = await state(request);
  const paypal = snapshot.paypal["PAYPAL-1"];
  paypal.status = "APPROVED";
  await seed(request, { paypal: snapshot.paypal });
  expect(await (await post({ action: "status", orderId: checkout.orderId })).json()).toMatchObject({ status: "processed" });
  snapshot = await state(request);
  expect(snapshot.tables.web_stripe_orders[0]).toMatchObject({ checkout_source: "pwa", merchant_name: "Alice Shop" });
  expect(Date.parse(snapshot.cloud.stores[0].service_end_at) - Date.parse(end)).toBe(30 * 86400000);
  expect((await request.post("/api/merchant-cloud-renewal", { headers: { Authorization: "Bearer " + session("bob").access_token },
    data: { action: "status", storeId, orderId: checkout.orderId } })).status()).toBe(403);
  await signIn(context, "admin");
  const list = await (await context.request.get("/api/admin/orders?source=pwa&q=CAPTURE-PAYPAL-1")).json();
  expect(list.items).toHaveLength(1);
  expect(list.items[0]).toMatchObject({ id: checkout.orderId, fulfillment_state: "applied", reversal_eligible: true });
  expect((await (await context.request.get("/api/admin/orders?source=web")).json()).items).toHaveLength(0);
  await seed(request, { refunds: { "external": { id: "REFUND-external", status: "COMPLETED", amount: { value: "49.00", currency_code: "USD" } } } });
  const event = { id: "REFUND-EVENT", event_type: "PAYMENT.CAPTURE.REFUNDED",
    resource: { id: "REFUND-external", links: [{ rel: "up", href: "https://api.paypal.com/v2/payments/captures/CAPTURE-PAYPAL-1" }] } };
  expect((await request.post("/api/paypal/webhook", { data: event })).status()).toBe(400);
  for (let i = 0; i < 2; i++)
    expect((await request.post("/api/paypal/webhook", { data: event, headers: { "paypal-transmission-sig": "fixture-valid" } })).status()).toBe(200);
  snapshot = await state(request);
  expect(snapshot.tables.web_stripe_orders[0].status).toBe("refunded");
  expect(snapshot.cloud.stores[0].service_end_at).toBe(end);
  expect(snapshot.cloud.cloud_renewal_applications[0].reversed_at).toBeTruthy();
  expect(await (await post({ action: "status", orderId: checkout.orderId })).json()).toMatchObject({ status: "refunded" });
});

test("续期失败最多安排三次自动重试，之后仅人工处理", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await (await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } })).json();
  const initial = await state(request);
  initial.paypal[created.paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: initial.paypal });
  await fault(request, "POST /rest/v1/rpc/apply_cloud_renewal", 4);
  await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId: created.paypalOrderId, expectedKind: "renew_cloud" } });
  for (let retry = 1; retry <= 3; retry++) {
    const current = await state(request);
    const order = current.tables.web_stripe_orders[0];
    expect(order).toMatchObject({ status: "failed", compensation_status: "pending_retry", retry_count: retry });
    order.next_retry_at = new Date(Date.now() - 60000).toISOString();
    await seed(request, { tables: current.tables });
    expect((await request.get("/api/stripe/compensate", { headers: { Authorization: "Bearer fixture-cron-secret" } })).status()).toBe(200);
  }
  const final = await state(request);
  expect(final.tables.web_stripe_orders[0]).toMatchObject({ status: "manual_review_required", retry_count: 3 });
  expect(final.cloud.stores[0].service_end_at).toBe(end);
  expect(final.calls.filter((c: { path: string }) => c.path.includes("/__paypal/v2/checkout/orders/") && c.path.endsWith("/capture"))).toHaveLength(1);
});

const old = () => new Date(Date.now() - 2 * 3600000).toISOString();
const recover = (request: any) => request.get("/api/stripe/compensate", {
  headers: { Authorization: "Bearer fixture-cron-secret" },
});
async function seedHold(request: any, attempted: boolean, providerStatus = "APPROVED") {
  await setup(request);
  const s = await state(request);
  await seed(request, {
    tables: { ...s.tables, web_stripe_orders: [{
      id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId, renew_id: "30d",
      status: "checkout_created", price_id: "paypal:renew_cloud:30d", stripe_session_id: "PAYPAL-1",
      amount_total: 4900, currency: "usd", created_at: old(), updated_at: old(),
      capture_attempted_at: attempted ? old() : null, next_capture_check_at: null,
    }] },
    cloud: { ...s.cloud, ndjc_renewal_holds: [{ order_id: orderId, store_id: storeId, created_at: old(), paid_at: null }] },
    paypal: { "PAYPAL-1": { id: "PAYPAL-1", status: providerStatus,
      purchase_units: [{ amount: { currency_code: "USD", value: "49.00" } }] } },
  });
}

test("未扣款占用关闭后释放，重复恢复不重复发放", async ({ request }) => {
  await seedHold(request, false);
  expect((await recover(request)).status()).toBe(200);
  let s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("canceled");
  expect(s.tables.web_stripe_orders[0].unpaid_closed_at).toBeTruthy();
  expect(s.cloud.ndjc_renewal_holds).toHaveLength(0);
  expect(s.cloud.ndjc_renewal_refund_guards[0].order_id).toBe(orderId);
  expect(s.cloud.stores[0].service_end_at).toBe(end);
  expect((await recover(request)).status()).toBe(200);
  s = await state(request);
  expect(s.calls.filter((c: { path: string }) => c.path.endsWith("/capture"))).toHaveLength(0);
});

test("扣款结果未知保留占用，确认终止后云端释放失败可再次恢复", async ({ request }) => {
  await seedHold(request, true);
  expect((await recover(request)).status()).toBe(200);
  let s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("checkout_created");
  expect(s.cloud.ndjc_renewal_holds).toHaveLength(1);
  s.paypal["PAYPAL-1"].status = "VOIDED";
  s.cloud.ndjc_renewal_holds[0].next_check_at = old();
  await seed(request, { paypal: s.paypal, cloud: s.cloud });
  await fault(request, "POST /rest/v1/rpc/ndjc_close_unpaid_renewal", 3);
  expect((await recover(request)).status()).toBe(200);
  s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("canceled");
  expect(s.cloud.ndjc_renewal_holds).toHaveLength(1);
  s.cloud.ndjc_renewal_holds[0].next_check_at = old();
  await seed(request, { cloud: s.cloud });
  expect((await recover(request)).status()).toBe(200);
  expect((await state(request)).cloud.ndjc_renewal_holds).toHaveLength(0);
});

test("关闭后收到有效付款转人工核对，不自动发放", async ({ context, request }) => {
  await seedHold(request, false);
  await recover(request);
  const snapshot = await state(request);
  snapshot.paypal["PAYPAL-1"] = { ...snapshot.paypal["PAYPAL-1"], ...paidPaypal(orderId)["PAYPAL-1"],
    purchase_units: [{ amount: { currency_code: "USD", value: "49.00" },
      payments: { captures: [{ id: "CAPTURE-PAYPAL-1", status: "COMPLETED",
        create_time: new Date().toISOString(), amount: { currency_code: "USD", value: "49.00" } }] } }] };
  await seed(request, { paypal: snapshot.paypal });
  const event = { id: "LATE-1", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: {
    id: "CAPTURE-PAYPAL-1", amount: { currency_code: "USD", value: "49.00" },
    supplementary_data: { related_ids: { order_id: "PAYPAL-1" } } } };
  expect((await request.post("/api/paypal/webhook", { data: event,
    headers: { "paypal-transmission-sig": "fixture-valid" } })).status()).toBe(200);
  const s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("manual_review_required");
  expect(s.cloud.stores[0].service_end_at).toBe(end);
  await signIn(context, "admin");
  expect((await context.request.post("/api/admin/orders/retry", { data: { orderId } })).status()).toBe(409);
});

test("撤销回调验签、云端同步失败恢复与重放不重复撤销", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  const { paypalOrderId } = await created.json();
  let s = await state(request);
  s.paypal[paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: s.paypal });
  expect((await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId } })).status()).toBe(200);
  const event = { id: "REV-1", event_type: "PAYMENT.CAPTURE.REVERSED", resource: {
    id: "CAPTURE-" + paypalOrderId, amount: { currency_code: "USD", value: "49.00" },
    supplementary_data: { related_ids: { order_id: paypalOrderId } } } };
  const webhook = (valid: boolean) => request.post("/api/paypal/webhook", {
    data: event, headers: valid ? { "paypal-transmission-sig": "fixture-valid" } : {},
  });
  expect((await webhook(false)).status()).toBe(400);
  await fault(request, "POST /rest/v1/rpc/ndjc_handle_renewal_payment_reversal");
  expect((await webhook(true)).status()).toBe(500);
  s = await state(request);
  expect(s.tables.web_stripe_orders[0].status).toBe("payment_reversed");
  expect((await recover(request)).status()).toBe(200);
  s = await state(request);
  expect(s.tables.web_stripe_orders[0].reversal_cloud_state).toBe("reversed");
  expect(s.cloud.stores[0].service_end_at).toBe(end);
  expect((await webhook(true)).status()).toBe(200);
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
  await seed(request, { cloud: { ...s.cloud, store_memberships: [{ store_id: storeId, auth_user_id: ids.alice, is_active: true }] } });
  const status = await context.request.post("/api/merchant-cloud-renewal", {
    headers: { Authorization: "Bearer " + session("alice").access_token },
    data: { action: "status", storeId, orderId: s.tables.web_stripe_orders[0].id },
  });
  expect(await status.json()).toMatchObject({ status: "manual_review_required", paymentReversed: true });
});

test("已开始使用的权益撤销转人工核对，保留其他权益", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const created = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  const { paypalOrderId } = await created.json();
  let s = await state(request);
  s.paypal[paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: s.paypal });
  expect((await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId } })).status()).toBe(200);
  s = await state(request);
  const renewedEnd = s.cloud.stores[0].service_end_at;
  s.cloud.cloud_renewal_applications[0].renewal_start_at = old();
  await seed(request, { cloud: s.cloud });
  const event = { id: "REV-USED", event_type: "PAYMENT.CAPTURE.REVERSED", resource: {
    id: "CAPTURE-" + paypalOrderId, amount: { currency_code: "USD", value: "49.00" },
    supplementary_data: { related_ids: { order_id: paypalOrderId } } } };
  expect((await request.post("/api/paypal/webhook", { data: event,
    headers: { "paypal-transmission-sig": "fixture-valid" } })).status()).toBe(200);
  s = await state(request);
  expect(s.tables.web_stripe_orders[0].reversal_cloud_state).toBe("review");
  expect(s.cloud.stores[0].service_end_at).toBe(renewedEnd);
  expect(s.cloud.ndjc_renewal_refund_guards).toHaveLength(1);
});

test("未发放订单收到撤销后禁止补发，金额不匹配不改变状态", async ({ context, request }) => {
  await seedHold(request, true, "COMPLETED");
  const event = { id: "REV-BEFORE", event_type: "PAYMENT.CAPTURE.REVERSED", resource: {
    id: "CAPTURE-PAYPAL-1", amount: { currency_code: "USD", value: "1.00" },
    supplementary_data: { related_ids: { order_id: "PAYPAL-1" } } } };
  const webhook = () => request.post("/api/paypal/webhook", { data: event,
    headers: { "paypal-transmission-sig": "fixture-valid" } });
  expect((await webhook()).status()).toBe(500);
  expect((await state(request)).tables.web_stripe_orders[0].status).toBe("checkout_created");
  event.resource.amount.value = "49.00";
  expect((await webhook()).status()).toBe(200);
  const s = await state(request);
  expect(s.tables.web_stripe_orders[0]).toMatchObject({ status: "payment_reversed", reversal_cloud_state: "blocked" });
  expect(s.cloud.ndjc_renewal_holds).toHaveLength(0);
  expect(s.cloud.stores[0].service_end_at).toBe(end);
  await signIn(context, "admin");
  expect((await context.request.post("/api/admin/orders/retry", { data: { orderId } })).status()).toBe(409);
  expect((await webhook()).status()).toBe(200);
});

test("撤销同步失败的订单轮转，后续订单仍能处理", async ({ request }) => {
  await setup(request);
  const s = await state(request);
  const orders = Array.from({ length: 4 }, (_, i) => ({
    id: "reversed-" + i, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    status: "payment_reversed", payment_reversed_at: old(), provider_reversal_event_id: "REV-" + i,
    reversal_cloud_synced_at: null, updated_at: old(),
  }));
  await seed(request, { tables: { ...s.tables, web_stripe_orders: orders } });
  await fault(request, "POST /rest/v1/rpc/ndjc_handle_renewal_payment_reversal", 3);
  expect((await recover(request)).status()).toBe(200);
  let current = await state(request);
  expect(current.tables.web_stripe_orders.every((o: any) => !o.reversal_cloud_synced_at)).toBe(true);
  expect((await recover(request)).status()).toBe(200);
  current = await state(request);
  expect(current.tables.web_stripe_orders.find((o: any) => o.id === "reversed-3").reversal_cloud_state).toBe("blocked");
});

test("PayPal 资源不存在时停止自动退款，修复核验后由管理员恢复", async ({ context, request }) => {
  await setup(request);
  const s = await state(request);
  const order = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId, renew_id: "30d",
    status: "manual_review_required", paid_at: new Date().toISOString(), amount_total: 4900, currency: "usd",
    price_id: "paypal:renew_cloud:30d", stripe_session_id: "PAYPAL-1", stripe_payment_intent_id: "CAPTURE-PAYPAL-1",
    updated_at: new Date().toISOString() };
  await seed(request, { tables: { ...s.tables, web_stripe_orders: [order] } });
  await signIn(context, "admin");
  const start = await context.request.post("/api/admin/orders/refund", { data: { orderId, action: "start", reason: "Duplicate" } });
  expect(start.status()).toBe(409);
  let current = await state(request);
  expect(current.tables.web_stripe_orders[0]).toMatchObject({ status: "refund_pending", provider_refund_status: "review_required" });
  const count = current.calls.filter((c: { path: string }) => c.path.includes("/__paypal/v2/checkout/orders/")).length;
  await recover(request);
  current = await state(request);
  expect(current.calls.filter((c: { path: string }) => c.path.includes("/__paypal/v2/checkout/orders/"))).toHaveLength(count);
  await seed(request, { paypal: paidPaypal(orderId) });
  const resolved = await context.request.post("/api/admin/orders/refund", {
    data: { orderId, action: "resolve", confirmedNoRefund: true },
  });
  expect(await resolved.json()).toMatchObject({ ok: true, status: "refunded" });
  expect((await state(request)).cloud.stores[0].service_end_at).toBe(end);
});

test("退款完成后重放付款通知不会重开订单", async ({ request }) => {
  await setup(request);
  const s = await state(request);
  await seed(request, { tables: { ...s.tables, web_stripe_orders: [{
    id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId, renew_id: "30d",
    status: "refunded", price_id: "paypal:renew_cloud:30d", stripe_session_id: "PAYPAL-1",
    stripe_payment_intent_id: "CAPTURE-PAYPAL-1", amount_total: 4900, currency: "usd",
  }] } });
  const event = { event_type: "PAYMENT.CAPTURE.COMPLETED", resource: {
    id: "CAPTURE-PAYPAL-1", supplementary_data: { related_ids: { order_id: "PAYPAL-1" } },
    amount: { currency_code: "USD", value: "49.00" },
  } };
  expect((await request.post("/api/paypal/webhook", { data: event,
    headers: { "paypal-transmission-sig": "fixture-valid" } })).status()).toBe(200);
  const current = await state(request);
  expect(current.tables.web_stripe_orders[0].status).toBe("refunded");
  expect(current.cloud.stores[0].service_end_at).toBe(end);
});

test("长期未知支付释放占用，迟到付款只进入人工核对", async ({ context, request }) => {
  await seedHold(request, true);
  const initial = await state(request);
  const past = new Date(Date.now() - 25 * 3600000).toISOString();
  Object.assign(initial.tables.web_stripe_orders[0], { created_at: past, capture_attempted_at: past });
  await seed(request, { tables: initial.tables });
  await recover(request);
  let current = await state(request);
  expect(current.tables.web_stripe_orders[0]).toMatchObject({ status: "manual_review_required" });
  expect(current.cloud.ndjc_renewal_holds).toHaveLength(0);
  expect(current.cloud.ndjc_renewal_refund_guards).toHaveLength(1);
  await signIn(context, "admin");
  const review = await (await context.request.get("/api/admin/orders?status=unfulfilled")).json();
  expect(review.items).toHaveLength(0);
  current.paypal["PAYPAL-1"] = { ...current.paypal["PAYPAL-1"], ...paidPaypal(orderId)["PAYPAL-1"] };
  await seed(request, { paypal: current.paypal });
  const event = { event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: "CAPTURE-PAYPAL-1",
    amount: { currency_code: "USD", value: "49.00" }, supplementary_data: { related_ids: { order_id: "PAYPAL-1" } } } };
  expect((await request.post("/api/paypal/webhook", { data: event,
    headers: { "paypal-transmission-sig": "fixture-valid" } })).status()).toBe(200);
  current = await state(request);
  expect(current.tables.web_stripe_orders[0]).toMatchObject({ status: "manual_review_required",
    stripe_payment_intent_id: "CAPTURE-PAYPAL-1" });
  expect(current.cloud.stores[0].service_end_at).toBe(end);
});

test("不同 PayPal 环境不会互用 checkout 或向错误环境请求捕获", async ({ context, request }) => {
  await setup(request);
  const initial = await state(request);
  const foreign = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    renew_id: "30d", status: "checkout_created", payment_environment: "live",
    price_id: "paypal:renew_cloud:30d", stripe_session_id: "FOREIGN-1", checkout_source: "web",
    amount_total: 4900, currency: "usd", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  await seed(request, { tables: { ...initial.tables, web_stripe_orders: [foreign] } });
  await signIn(context, "alice");
  expect((await context.request.post("/api/paypal/capture-order", { data: { paypalOrderId: "FOREIGN-1" } })).ok()).toBeFalsy();
  expect((await state(request)).calls.filter((c: {path:string}) => c.path.includes("/__paypal/v2/checkout/orders/FOREIGN-1"))).toHaveLength(0);
  const response = await context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId: "30d" } });
  expect(response.status()).toBe(200);
  const current = await state(request);
  expect(current.tables.web_stripe_orders.find((o: any) => o.id === orderId).status).toBe("checkout_created");
  expect(current.tables.web_stripe_orders.find((o: any) => o.id !== orderId).payment_environment).toBe("sandbox");
  expect(current.cloud.stores[0].service_end_at).toBe(end);
});

test("Web 和 PWA 统一显示已付续期失败，旧未扣款关闭订单无异常", async ({ page, context, request }) => {
  await setup(request);
  const initial = await state(request);
  const now = new Date().toISOString();
  const closed = { id: orderId, user_id: ids.alice, order_kind: "renew_cloud", store_id: storeId,
    renew_id: "30d", status: "manual_review_required", compensation_status: "manual_review_required",
    unpaid_closed_at: now, unpaid_cloud_closed_at: now, paid_at: null, stripe_payment_intent_id: null,
    capture_attempted_at: null, created_at: now, updated_at: now };
  const failed = { ...closed, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", unpaid_closed_at: null,
    unpaid_cloud_closed_at: null, paid_at: now, stripe_payment_intent_id: "CAPTURE-B", capture_attempted_at: now };
  await seed(request, { tables: { ...initial.tables, web_stripe_orders: [closed] },
    cloud: { ...initial.cloud, store_memberships: [{ store_id: storeId, auth_user_id: ids.alice, is_active: true }] } });
  await signIn(context, "alice");
  const headers = { Authorization: "Bearer " + session("alice").access_token };
  const post = (data: object) => request.post("/api/merchant-cloud-renewal", { data: { storeId, ...data }, headers });
  const webQuote = () => context.request.get("/api/cloud-renewal-status?storeId=" + storeId);
  expect(await (await post({ action:"status", orderId })).json()).toMatchObject({ checkoutState:"closed_unpaid" });
  expect(await (await webQuote()).json()).toMatchObject({ renewal:{ renewalFailed:false, blockingOrder:null } });
  expect(await (await post({ action:"quote" })).json()).toMatchObject({ renewal:{ renewalFailed:false, blockingOrder:null } });
  await page.goto("/renew-cloud?storeId="+storeId);
  await expect(page.getByRole("button",{name:/Continue with PayPal/})).toBeEnabled();
  await seed(request,{tables:{...initial.tables,web_stripe_orders:[closed,failed]}});
  expect(await (await webQuote()).json()).toMatchObject({ renewal:{ renewalFailed:true, blockingOrder:{orderId:failed.id,checkoutState:"renewal_failed"} } });
  expect(await (await post({ action:"quote" })).json()).toMatchObject({ renewal:{ renewalFailed:true, blockingOrder:{orderId:failed.id,checkoutState:"renewal_failed"} } });
  await page.reload();
  await expect(page.getByText(/Renewal failed. Please contact support/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Check payment",exact:true})).toBeDisabled();
  await seed(request,{tables:{...initial.tables,web_stripe_orders:[closed,{...failed,status:"refunded",refunded_at:now}]}});
  await page.getByRole("button",{name:"Check again"}).click();
  await expect(page.getByRole("button",{name:/Continue with PayPal/})).toBeEnabled();
});

test("PWA 取消未批准续费后可选择新套餐，已批准或越权订单不可取消", async ({ request }) => {
  await setup(request);
  const initial = await state(request);
  await seed(request, { cloud: { ...initial.cloud, stores: [store()],
    store_memberships: [{ store_id: storeId, auth_user_id: ids.alice, is_active: true }],
    store_pwa_profiles: [{ store_id: storeId, app_name: "Alice Shop" }] } });
  const headers = { Authorization: "Bearer " + session("alice").access_token };
  const post = (data: object) => request.post("/api/merchant-cloud-renewal", { data: { storeId, ...data }, headers });
  const first = await (await post({ action: "checkout", renewId: "30d" })).json();
  expect(first.ok).toBe(true);
  expect(await (await post({ action: "quote" })).json()).toMatchObject({
    renewal: { blockingOrder: { orderId: first.orderId, renewId: "30d", checkoutState: "checkout_created" } }
  });
  expect(await (await post({ action: "status", orderId: first.orderId })).json()).toMatchObject({
    checkoutState: "checkout_created", approvalUrl: expect.any(String), renewId: "30d"
  });
  expect((await request.post("/api/merchant-cloud-renewal", { data: { storeId, action: "cancel", orderId: first.orderId },
    headers: { Authorization: "Bearer " + session("bob").access_token } })).status()).toBe(403);
  expect((await post({ action: "cancel", orderId: first.orderId })).status()).toBe(200);
  expect((await post({ action: "cancel", orderId: first.orderId })).status()).toBe(200);
  expect(await (await post({ action: "status", orderId: first.orderId })).json()).toMatchObject({ checkoutState: "closed_unpaid" });
  const second = await (await post({ action: "checkout", renewId: "90d" })).json();
  expect(second.orderId).not.toBe(first.orderId);
  const snapshot = await state(request);
  const paypalId = Object.keys(snapshot.paypal).find(id => id !== "PAYPAL-1") || "PAYPAL-2";
  snapshot.paypal[paypalId].status = "APPROVED";
  await seed(request, { paypal: snapshot.paypal });
  expect((await post({ action: "cancel", orderId: second.orderId })).status()).toBe(409);
  expect(await (await post({ action: "status", orderId: second.orderId })).json()).toMatchObject({ checkoutState: "processed" });
  const final = await state(request);
  expect(final.calls.filter((c: { path: string }) => c.path.includes("/__paypal/v2/checkout/orders/") && c.path.endsWith("/capture"))).toHaveLength(1);
  expect(final.cloud.cloud_renewal_applications).toHaveLength(1);
});

test("Web 取消未付款续费并释放套餐，保护已批准及越权订单", async ({ context, request }) => {
  await setup(request);
  await signIn(context, "alice");
  const create = (renewId: string) => context.request.post("/api/paypal/create-renew-order", { data: { storeId, renewId } });
  const cancel = (orderId: string) => context.request.post("/api/cloud-renewal-status", { data: { action: "cancel", storeId, orderId } });
  const quote = () => context.request.get("/api/cloud-renewal-status?storeId=" + storeId);
  const first = await (await create("30d")).json();
  expect(first.ok).toBe(true);
  const block = (await (await quote()).json()).renewal.blockingOrder;
  expect(block).toMatchObject({ renewId: "30d", checkoutState: "checkout_created" });
  const status = await (await context.request.get("/api/cloud-renewal-status?storeId=" + storeId + "&orderId=" + block.orderId)).json();
  expect(status).toMatchObject({ checkoutState: "checkout_created", approvalUrl: expect.any(String) });
  expect((await cancel("bad-id")).status()).toBe(400);
  expect((await cancel(block.orderId)).status()).toBe(200);
  expect((await cancel(block.orderId)).status()).toBe(200);
  expect((await (await quote()).json()).renewal.blockingOrder).toBeNull();
  const second = await (await create("90d")).json();
  expect(second.paypalOrderId).not.toBe(first.paypalOrderId);
  const snapshot = await state(request);
  const secondBlock = (await (await quote()).json()).renewal.blockingOrder;
  snapshot.paypal[second.paypalOrderId].status = "APPROVED";
  await seed(request, { paypal: snapshot.paypal });
  expect((await cancel(secondBlock.orderId)).status()).toBe(409);
  await signIn(context, "bob");
  expect((await cancel(secondBlock.orderId)).status()).toBe(403);
  const final = await state(request);
  expect(final.cloud.stores[0].service_end_at).toBe(end);
});

test("Web 续费操作拒绝非 JSON 请求与未登录请求", async ({ request }) => {
  const data = JSON.stringify({ action: "cancel", storeId, orderId });
  expect((await request.post("/api/cloud-renewal-status", { data, headers: { "Content-Type": "text/plain" } })).status()).toBe(415);
  expect((await request.post("/api/cloud-renewal-status", { data, headers: { "Content-Type": "application/json" } })).status()).toBe(401);
});
