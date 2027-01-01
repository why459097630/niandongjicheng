/** Pure presentation policy. Payment and fulfillment are independent facts. */
export type RenewalOrderEvidence = {
  id: string;
  store_id: string | null;
  order_kind: string;
  status: string;
  renew_id?: string | null;
  paid_at?: string | null;
  stripe_payment_intent_id?: string | null;
  compensation_status?: string | null;
  renewal_applied_at?: string | null;
  refunded_at?: string | null;
  refund_started_at?: string | null;
  provider_refund_id?: string | null;
  stripe_refund_id?: string | null;
  payment_reversed_at?: string | null;
  unpaid_closed_at?: string | null;
  amount_total?: number | null;
  currency?: string | null;
};
export type RenewalReceiptEvidence = {
  order_id: string;
  store_id: string;
  renew_id: string | null;
  applied_at: string | null;
  reversed_at?: string | null;
};
export type LastRenewal = { appliedAt: string; days: number };
export type RenewalPresentation = "unpaid" | "processing" | "failed" | "applied" | "refunded" | "unknown";
export type RenewalSummary<T extends RenewalOrderEvidence> = {
  lastRenewal: LastRenewal | null;
  renewalFailed: boolean;
  effectiveOrders: T[];
};

export function isFinalPaidReview(order: Pick<RenewalOrderEvidence, "status" | "paid_at" | "stripe_payment_intent_id" | "compensation_status" | "refund_started_at" | "refunded_at" | "provider_refund_id" | "stripe_refund_id" | "payment_reversed_at">): boolean {
  return Boolean(order.paid_at && order.stripe_payment_intent_id) &&
    ["failed", "manual_review_required"].includes(order.status) &&
    !["pending_retry", "retrying"].includes(order.compensation_status || "") &&
    !order.refund_started_at && !order.refunded_at && !order.provider_refund_id && !order.stripe_refund_id && !order.payment_reversed_at;
}

// A refund can be requested for a completed renewal or a final failed
// fulfillment. Cloud receipt validation remains authoritative on the server.
export function canRequestRenewalRefund(order: RenewalOrderEvidence & { build_started_at?: string | null }): boolean {
  return Boolean(order.paid_at && order.stripe_payment_intent_id) &&
    !order.refund_started_at && !order.refunded_at && !order.provider_refund_id &&
    !order.stripe_refund_id && !order.payment_reversed_at &&
    !order.build_started_at && (order.status === "processed" || isFinalPaidReview(order));
}

export function renewalPresentation(order: RenewalOrderEvidence, receipt: RenewalReceiptEvidence | null, evidenceKnown: boolean): RenewalPresentation {
  if (["refunded", "payment_reversed"].includes(order.status) || order.refunded_at || order.payment_reversed_at ||
      (receipt?.order_id === order.id && receipt.store_id === order.store_id && receipt.reversed_at)) return "refunded";
  if (!order.paid_at || !order.stripe_payment_intent_id) return "unpaid";
  if (!evidenceKnown) return "unknown";
  if (receipt?.order_id === order.id && receipt.store_id === order.store_id && !receipt.reversed_at) return "applied";
  if (order.renewal_applied_at || order.status === "processed") return "unknown";
  if (order.status === "refund_pending" || order.refund_started_at) return "processing";
  if (["pending_retry", "retrying"].includes(order.compensation_status || "")) return "processing";
  if (isFinalPaidReview(order)) return "failed";
  return "processing";
}

export function summarizeRenewals<T extends RenewalOrderEvidence>(
  orders: readonly T[], receipts: readonly RenewalReceiptEvidence[], evidenceKnown: boolean,
): Map<string, RenewalSummary<T>> {
  const receiptByOrder = new Map(receipts.map(r => [r.order_id, r]));
  const summaries = new Map<string, RenewalSummary<T>>();
  for (const order of orders) {
    if (order.order_kind !== "renew_cloud" || !order.store_id) continue;
    let summary = summaries.get(order.store_id);
    if (!summary) {
      summary = { lastRenewal: null, renewalFailed: false, effectiveOrders: [] };
      summaries.set(order.store_id, summary);
    }
    const receipt = receiptByOrder.get(order.id) || null;
    const status = renewalPresentation(order, receipt, evidenceKnown);
    if (status === "failed") summary.renewalFailed = true;
    if (status !== "applied" || !receipt || order.status === "refund_pending" || order.refund_started_at) continue;
    // A matching cloud receipt is authoritative for fulfillment; use its package and applied time.
    if (receipt.renew_id !== order.renew_id) continue;
    const days = receipt.renew_id === "30d" ? 30 : receipt.renew_id === "90d" ? 90 : receipt.renew_id === "180d" ? 180 : 0;
    if (!days || !receipt.applied_at || !Number.isFinite(Date.parse(receipt.applied_at))) continue;
    summary.effectiveOrders.push(order);
    if (!summary.lastRenewal || Date.parse(receipt.applied_at) > Date.parse(summary.lastRenewal.appliedAt)) {
      summary.lastRenewal = { appliedAt: receipt.applied_at, days };
    }
  }
  return summaries;
}
