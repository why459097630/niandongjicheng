import Stripe from "stripe";
import { getPayPalAccessToken, getPayPalBaseUrl, getPayPalOrder, getPayPalCapture, PayPalRequestError } from "@/lib/paypal/client";
import type { PaymentProvider } from "@/lib/payments/orderSafety";

export class RefundReviewRequired extends Error {}

function providerFailure(status: number, name: string, issue: string) {
  const message = `PayPal refund HTTP ${status} name=${name} issue=${issue}`;
  return [400, 401, 403, 404, 422].includes(status) ? new RefundReviewRequired(message) : new Error(message);
}

async function readPayPalEvidence<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof PayPalRequestError && [400, 401, 403, 404, 422].includes(error.status)) {
      throw new RefundReviewRequired("PayPal resource is unavailable. Verify account and environment.");
    }
    throw error;
  }
}

export async function verifyPayPalRenewalCapture(input: {
  sessionId: string; orderId: string; captureId: string; amountCents: number; currency: string;
}) {
  const order = await readPayPalEvidence(() => getPayPalOrder(input.sessionId));
  const units = order.purchase_units || [];
  const unit = units.length === 1 ? units[0] : undefined;
  const captures = unit?.payments?.captures || [];
  const capture = captures.length === 1 ? captures[0] : undefined;
  if (order.status !== "COMPLETED" || !unit || (unit.reference_id !== input.orderId && unit.custom_id !== input.orderId) ||
      (unit.reference_id && unit.reference_id !== input.orderId) || (unit.custom_id && unit.custom_id !== input.orderId) ||
      capture?.id !== input.captureId) throw new RefundReviewRequired("PayPal order or capture does not match.");
  const verified = await readPayPalEvidence(() => getPayPalCapture(input.captureId));
  if (verified.amount?.currency_code?.toUpperCase() !== input.currency.toUpperCase() ||
      Math.round(Number(verified.amount?.value) * 100) !== input.amountCents) {
    throw new RefundReviewRequired("PayPal capture amount or currency does not match.");
  }
  return verified;
}

// An externally created refund must identify the same capture before it is attached.
export async function readVerifiedPayPalRefund(refundId: string, captureId: string): Promise<RefundSnapshot> {
  const token = await getPayPalAccessToken();
  const response = await fetch(`${getPayPalBaseUrl()}/v2/payments/refunds/${encodeURIComponent(refundId)}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => null);
  const up = Array.isArray(data?.links) ? data.links.find((l: { rel?: string }) => l.rel === "up")?.href : "";
  const linkedCapture = typeof up === "string" && /\/v2\/payments\/captures\/([A-Za-z0-9_-]+)(?:[?#]|$)/.exec(up)?.[1];
  if (!response.ok || data?.id !== refundId || linkedCapture !== captureId) {
    throw new RefundReviewRequired("PayPal refund cannot be linked to this capture.");
  }
  return { id: data.id, status: String(data.status || "unknown"),
    amountCents: Math.round(Number(data.amount?.value) * 100), currency: String(data.amount?.currency_code || "") };
}

export type RefundSnapshot = {
  id: string;
  status: string;
  amountCents: number;
  currency: string;
};

function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("STRIPE_SECRET_KEY is required.");
  return new Stripe(key, { timeout: 15000, maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient() });
}

async function paypalRefundRequest(path: string, requestId?: string): Promise<RefundSnapshot> {
  const token = await getPayPalAccessToken();
  const response = await fetch(getPayPalBaseUrl() + path, {
    method: requestId ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(requestId ? { "PayPal-Request-Id": requestId } : {}),
    },
    ...(requestId ? { body: "{}" } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.id) {
    // Keep provider diagnostics without logging response bodies or credentials.
    const code = (value: unknown) => typeof value === "string" && /^[a-z0-9_]{1,80}$/i.test(value)
      ? value : "unknown";
    throw providerFailure(response.status, code(data?.name),
      code(data?.details?.[0]?.issue) + " debug_id=" + code(data?.debug_id));
  }
  return {
    id: String(data.id),
    status: String(data.status || "unknown"),
    amountCents: Math.round(Number(data.amount?.value) * 100),
    currency: String(data.amount?.currency_code || ""),
  };
}

function stripeSnapshot(refund: Stripe.Refund): RefundSnapshot {
  return { id: refund.id, status: refund.status || "unknown",
    amountCents: refund.amount, currency: refund.currency };
}

export async function submitProviderRefund(provider: PaymentProvider, paymentId: string, orderId: string): Promise<RefundSnapshot> {
  if (provider === "paypal") {
    return paypalRefundRequest(`/v2/payments/captures/${encodeURIComponent(paymentId)}/refund`, orderId);
  }
  const refund = await stripeClient().refunds.create(
    { payment_intent: paymentId, metadata: { orderId } },
    { idempotencyKey: `ndjc-refund-${orderId}` },
  );
  return stripeSnapshot(refund);
}

export async function readProviderRefund(provider: PaymentProvider, refundId: string): Promise<RefundSnapshot> {
  if (provider === "paypal") {
    return paypalRefundRequest(`/v2/payments/refunds/${encodeURIComponent(refundId)}`);
  }
  return stripeSnapshot(await stripeClient().refunds.retrieve(refundId));
}
