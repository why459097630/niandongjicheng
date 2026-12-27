import Stripe from "stripe";
import { getPayPalAccessToken, getPayPalBaseUrl } from "@/lib/paypal/client";
import type { PaymentProvider } from "@/lib/payments/orderSafety";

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
    throw new Error(`PayPal refund HTTP ${response.status} name=${code(data?.name)} ` +
      `issue=${code(data?.details?.[0]?.issue)} debug_id=${code(data?.debug_id)}`);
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
