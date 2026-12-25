import { test, expect } from "@playwright/test";
import { canReplayRefund, canStartRefund, getPaymentProvider, getRefundOutcome, matchesFullRefund } from "../../lib/payments/orderSafety";
import { getOrderCategory } from "../../lib/payments/adminOrders";

test("识别历史 Stripe 与 PayPal，未知平台禁止退款", () => {
  expect(getPaymentProvider({ price_id: "paypal:renew_cloud:30d", stripe_payment_intent_id: "CAPTURE123" })).toBe("paypal");
  expect(getPaymentProvider({ price_id: "price_old", stripe_payment_intent_id: "pi_123" })).toBe("stripe");
  expect(getPaymentProvider({ stripe_payment_intent_id: "unknown" })).toBeNull();
});

test("退款只能对已付款且未发放的失败订单发起", () => {
  const order = { status: "manual_review_required", paid_at: "2026-12-01T00:00:00Z" };
  expect(canStartRefund(order)).toBe(true);
  for (const change of [{ status: "processed" }, { paid_at: null }, { renewal_applied_at: "now" },
    { build_started_at: "now" }, { refund_started_at: "now" }, { provider_refund_id: "refund" }]) {
    expect(canStartRefund({ ...order, ...change })).toBe(false);
  }
});

test("退款核对金额币种、状态和重放时间", () => {
  const order = { amount_total: 4900, currency: "usd" };
  expect(matchesFullRefund(order, { amountCents: 4900, currency: "USD" })).toBe(true);
  expect(matchesFullRefund(order, { amountCents: 1000, currency: "USD" })).toBe(false);
  expect(matchesFullRefund(order, { amountCents: 4900, currency: "EUR" })).toBe(false);
  expect(getRefundOutcome("COMPLETED")).toBe("completed");
  expect(getRefundOutcome("pending")).toBe("pending");
  expect(getRefundOutcome("failed")).toBe("failed");
  const now = Date.now();
  expect(canReplayRefund(new Date(now - 1000).toISOString(), now)).toBe(true);
  expect(canReplayRefund(new Date(now - 7 * 3600000).toISOString(), now)).toBe(false);
  expect(canReplayRefund(null, now)).toBe(false);
});

test("补偿和退款分类保持互斥", () => {
  expect(getOrderCategory({ status: "failed", compensation_status: "pending_retry" })).toBe("processing");
  expect(getOrderCategory({ status: "failed", compensation_status: "none" })).toBe("unfulfilled");
  expect(getOrderCategory({ status: "refund_pending" })).toBe("refund_pending");
  expect(getOrderCategory({ status: "refunded" })).toBe("refunded");
});
