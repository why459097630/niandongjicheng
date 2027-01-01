import type { PayPalCaptureResponse } from "@/lib/paypal/client";

export function unpaidCheckoutCanClose(order: PayPalCaptureResponse, attempted: boolean): boolean {
  const captures = (order.purchase_units || []).flatMap(unit => unit.payments?.captures || []);
  if (captures.some(capture => !["DECLINED", "DENIED", "FAILED"].includes(capture.status || ""))) return false;
  if (order.status === "VOIDED") return true;
  if (order.status === "COMPLETED" && captures.length > 0) return true;
  // An unattempted checkout can be closed locally. The Web row is closed
  // atomically before the cloud guard is written, so a late capture cannot start.
  return !attempted && captures.length === 0 && ["CREATED", "SAVED", "APPROVED", "PAYER_ACTION_REQUIRED"].includes(order.status);
}


/** User cancellation is limited to an unapproved checkout with no financial evidence. */
export function userCanCancelRenewal(
  order: { status: string; capture_attempted_at?: string | null; paid_at?: string | null; stripe_payment_intent_id?: string | null; refund_started_at?: string | null },
  provider: PayPalCaptureResponse,
): boolean {
  if (order.status !== "checkout_created" || order.capture_attempted_at || order.paid_at ||
      order.stripe_payment_intent_id || order.refund_started_at) return false;
  if (!["CREATED", "SAVED", "PAYER_ACTION_REQUIRED"].includes(provider.status)) return false;
  return !(provider.purchase_units || []).some(unit =>
    Boolean(unit.payments?.captures?.length || unit.payments?.authorizations?.length));
}
