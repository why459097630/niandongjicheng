export type PaymentProvider = "paypal" | "stripe";

export function getPaymentProvider(order: {
  price_id?: string | null;
  stripe_payment_intent_id?: string | null;
}): PaymentProvider | null {
  if (order.price_id?.startsWith("paypal:")) return "paypal";
  if (order.stripe_payment_intent_id?.startsWith("pi_")) return "stripe";
  return null;
}

export function getRefundOutcome(status: string): "completed" | "pending" | "failed" {
  const normalized = status.toLowerCase();
  if (normalized === "completed" || normalized === "succeeded") return "completed";
  if (normalized === "failed" || normalized === "cancelled" || normalized === "canceled" || normalized === "denied") return "failed";
  return "pending";
}

// Stripe keeps idempotency keys for at least 24 hours. Stop replaying earlier
// when the first response was lost and no provider refund ID was saved.
export function canReplayRefund(startedAt: string | null | undefined, now = Date.now()): boolean {
  if (!startedAt) return false;
  const started = Date.parse(startedAt);
  return Number.isFinite(started) && started <= now && now - started < 6 * 60 * 60 * 1000;
}

export function matchesFullRefund(
  order: { amount_total: number | null; currency: string | null },
  refund: { amountCents: number; currency: string },
): boolean {
  return Number.isSafeInteger(order.amount_total) && Number(order.amount_total) > 0 &&
    order.amount_total === refund.amountCents &&
    Boolean(order.currency) && order.currency!.toUpperCase() === refund.currency.toUpperCase();
}

export function canStartRefund(order: {
  status: string; paid_at?: string | null; renewal_applied_at?: string | null;
  build_started_at?: string | null; refund_started_at?: string | null;
  provider_refund_id?: string | null; stripe_refund_id?: string | null;
}): boolean {
  return ["failed", "manual_review_required"].includes(order.status) &&
    Boolean(order.paid_at) && !order.renewal_applied_at && !order.build_started_at &&
    !order.refund_started_at && !order.provider_refund_id && !order.stripe_refund_id;
}
