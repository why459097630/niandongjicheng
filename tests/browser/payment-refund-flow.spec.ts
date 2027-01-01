import { test, expect } from "@playwright/test";
import { startRefund, reconcileRefund } from "../../lib/payments/refundService";

const id = "11111111-1111-4111-8111-111111111111";
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
type Row = Record<string, string | number | null>;
let row: Row;
let requests: string[];
let providerStatus: string;
let cloudBlocked: boolean;
let loseResponse: boolean;
let applied: boolean;
let refundAmount: number;

test.beforeEach(() => {
  Object.assign(process.env, {
    WEB_SUPABASE_URL: "https://web.test", WEB_SUPABASE_SERVICE_ROLE_KEY: "test",
    APP_CLOUD_SUPABASE_URL: "https://cloud.test", APP_CLOUD_SUPABASE_SECRET_KEY: "test",
    PAYPAL_CLIENT_ID: "test", PAYPAL_CLIENT_SECRET: "test", PAYPAL_MODE: "sandbox", STRIPE_SECRET_KEY: "sk_test_mock",
  });
  row = { id, order_kind: "renew_cloud", user_id: "22222222-2222-4222-8222-222222222222",
    store_id: "store_000001", run_id: null, renew_id: "30d", price_id: "paypal:renew_cloud:30d",
    stripe_session_id: "ORDER1", stripe_payment_intent_id: "CAPTURE1", stripe_refund_id: null, status: "manual_review_required",
    paid_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    amount_total: 4900, currency: "usd", renewal_applied_at: null, build_started_at: null,
    refund_started_at: null, provider_refund_id: null };
  requests = []; providerStatus = "PENDING"; cloudBlocked = false; loseResponse = false; applied = false; refundAmount = 4900;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = init?.method || (input instanceof Request ? input.method : "GET");
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    if (url.hostname.includes("paypal.com")) {
      if (url.pathname.includes("oauth2/token")) return json({ access_token: "token" });
      if (url.pathname === "/v2/checkout/orders/ORDER1") return json({ id: "ORDER1", status: "COMPLETED",
        purchase_units: [{ reference_id: id, custom_id: id, payments: { captures: [{ id: "CAPTURE1", status: "COMPLETED" }] } }] });
      if (url.pathname === "/v2/payments/captures/CAPTURE1") return json({ id: "CAPTURE1", status: "COMPLETED",
        amount: { value: "49.00", currency_code: "USD" } });
      requests.push(method + " " + url.pathname);
      if (method === "POST") {
        const headers = new Headers(init?.headers);
        expect(headers.get("PayPal-Request-Id")).toBe(id);
        if (loseResponse) { loseResponse = false; throw new Error("timeout after acceptance"); }
      }
      return json({ id: "REFUND1", status: providerStatus, amount: { value: (refundAmount / 100).toFixed(2), currency_code: "USD" } });
    }
    if (url.hostname === "api.stripe.com") {
      requests.push(method + " " + url.pathname);
      if (method === "POST") {
        expect(new Headers(init?.headers).get("idempotency-key")).toBe("ndjc-refund-" + id);
      }
      return json({ id: "re_mock", object: "refund", status: providerStatus.toLowerCase(),
        amount: refundAmount, currency: "usd", payment_intent: "pi_mock" });
    }
    if (url.hostname === "cloud.test") {
      if (url.pathname.includes("cloud_renewal_applications")) return json(applied ? [{ order_id: id, store_id: "store_000001", renew_id: "30d", reversed_at: null }] : []);
      if (url.pathname.includes("/rpc/")) {
        requests.push(url.pathname);
        return cloudBlocked ? json({ message: "blocked" }, 400) : json(null);
      }
    }
    if (url.hostname === "web.test" && url.pathname.endsWith("/rpc/ndjc_claim_renew_refund_submit")) return json(true);
    if (url.hostname === "web.test" && url.pathname.includes("user_operation_logs")) return json(null, 201);
    if (url.hostname === "web.test" && url.pathname.includes("web_stripe_orders")) {
      if (method === "PATCH") {
        for (const [key, value] of url.searchParams) {
          if (key === "select") continue;
          if (value === "is.null" && row[key] != null) return json([]);
          if (value.startsWith("eq.") && String(row[key]) !== value.slice(3)) return json([]);
          if (value.startsWith("in.") && !value.includes(String(row[key]))) return json([]);
        }
        Object.assign(row, JSON.parse(String(init?.body)));
      }
      return json([row]);
    }
    throw new Error("Unexpected mock request " + url.hostname + url.pathname);
  }) as typeof fetch;
});
test.afterEach(() => { globalThis.fetch = originalFetch; process.env = { ...originalEnv }; });

test("PayPal 退款先锁定云端，再查询完成并释放续费占用", async () => {
  expect((await startRefund(id, "Duplicate")).status).toBe("refund_pending");
  expect(row.provider_refund_id).toBe("REFUND1");
  expect(requests[0]).toContain("ndjc_lock_renewal_refund");
  expect(requests[1]).toContain("/captures/CAPTURE1/refund");
  providerStatus = "COMPLETED";
  expect((await reconcileRefund(id)).status).toBe("refunded");
  expect(row.status).toBe("refunded");
  expect(requests.some(x => x.includes("ndjc_complete_renewal_refund"))).toBe(true);
  const before = requests.length;
  await reconcileRefund(id);
  expect(requests.length).toBe(before);
});

test("已续期可退款，云端锁定失败时不调用支付平台", async () => {
  applied = true;
  row.status = "processed";
  row.renewal_applied_at = "2026-12-01T00:00:00Z";
  providerStatus = "COMPLETED";
  expect((await startRefund(id, "Duplicate")).status).toBe("refunded");
  expect(requests.some(x => x.includes("ndjc_complete_renewal_refund"))).toBe(true);
});

test("云端锁定失败时不调用退款", async () => {
  cloudBlocked = true;
  expect((await startRefund(id, "Duplicate")).ok).toBe(false);
  expect(requests.some(x => x.includes("/captures/"))).toBe(false);
});

test("已续期但云端凭证缺失时禁止退款", async () => {
  row.status = "processed";
  expect((await startRefund(id, "Duplicate")).ok).toBe(false);
  expect(requests).toEqual([]);
});

test("支付平台响应丢失后以相同请求编号重试", async () => {
  loseResponse = true;
  expect((await startRefund(id, "Duplicate")).ok).toBe(false);
  expect(row.status).toBe("refund_pending");
  providerStatus = "COMPLETED";
  expect((await reconcileRefund(id)).status).toBe("refunded");
  expect(requests.filter(x => x.includes("/captures/"))).toHaveLength(2);
});

test("旧退款记录缺少请求凭据时禁止重新发起", async () => {
  row.status = "refund_pending";
  expect((await reconcileRefund(id)).ok).toBe(false);
  expect(requests).toEqual([]);
});

test("历史 Stripe 订单使用 Stripe 退款与固定幂等编号", async () => {
  row.price_id = "price_legacy"; row.stripe_payment_intent_id = "pi_mock";
  expect((await startRefund(id, "Duplicate")).status).toBe("refund_pending");
  expect(requests).toContain("POST /v1/refunds");
  providerStatus = "succeeded";
  expect((await reconcileRefund(id)).status).toBe("refunded");
  expect(requests).toContain("GET /v1/refunds/re_mock");
});

test("退款金额不一致时保留待核对状态", async () => {
  refundAmount = 1000; providerStatus = "COMPLETED";
  expect((await startRefund(id, "Duplicate")).ok).toBe(false);
  expect(row.status).toBe("refund_pending");
  expect(row.provider_refund_status).toBe("amount_mismatch");
  expect(requests.some(x => x.includes("ndjc_complete_renewal_refund"))).toBe(false);
});

test("PayPal 退款失败记录阶段和错误码，不保存退款成功状态", async () => {
  const mockFetch = globalThis.fetch;
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => { logs.push(args); };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname.includes("paypal.com") && url.pathname.endsWith("/refund")) {
      return Response.json({
        name: "UNPROCESSABLE_ENTITY",
        details: [{ issue: "REFUND_NOT_ALLOWED", description: "Private response body" }],
        debug_id: "abc123",
      }, { status: 422 });
    }
    return mockFetch(input, init);
  }) as typeof fetch;
  try {
    expect((await startRefund(id, "Duplicate")).ok).toBe(false);
    expect(row.status).toBe("refund_pending");
    expect(row.provider_refund_id).toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0][0]).toBe("NDJC refund reconciliation failed");
    expect(logs[0][1]).toMatchObject({
      orderId: id, provider: "paypal", stage: "submit_provider_refund",
      message: "PayPal refund HTTP 422 name=UNPROCESSABLE_ENTITY issue=REFUND_NOT_ALLOWED debug_id=abc123",
    });
    expect(JSON.stringify(logs)).not.toContain("Private response body");
  } finally {
    console.error = originalError;
    globalThis.fetch = mockFetch;
  }
});

test("退款异常日志隐藏配置密钥", async () => {
  const mockFetch = globalThis.fetch;
  const originalError = console.error;
  const logs: unknown[][] = [];
  process.env.PAYPAL_CLIENT_SECRET = "sensitive-test-secret";
  console.error = (...args: unknown[]) => { logs.push(args); };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname.includes("paypal.com") && url.pathname.endsWith("/refund")) {
      throw new Error("connection failed sensitive-test-secret Bearer private-token");
    }
    return mockFetch(input, init);
  }) as typeof fetch;
  try {
    expect((await startRefund(id, "Duplicate")).ok).toBe(false);
    expect(JSON.stringify(logs)).not.toContain("sensitive-test-secret");
    expect(JSON.stringify(logs)).not.toContain("private-token");
    expect(JSON.stringify(logs)).toContain("[redacted]");
  } finally {
    console.error = originalError;
    globalThis.fetch = mockFetch;
  }
});
