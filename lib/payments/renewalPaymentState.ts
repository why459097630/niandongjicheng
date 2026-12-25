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

