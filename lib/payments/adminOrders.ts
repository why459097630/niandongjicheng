export const orderCategories = ["unfulfilled", "processing", "renewed", "refund_pending", "refunded", "reversed"] as const;
export type OrderCategory = typeof orderCategories[number];
export type OrderFilter = OrderCategory | "all";

// Initial renewal processing is tracked in the database, but only completed
// attempts (and already-visible manual processing) appear in the payment list.
export const visiblePaymentOrders = "and(order_kind.neq.renew_cloud,or(paid_at.not.is.null,status.eq.payment_reversed)),and(order_kind.eq.renew_cloud,paid_at.not.is.null,stripe_payment_intent_id.not.is.null,or(status.in.(processed,refund_pending,refunded,payment_reversed),and(status.in.(failed,manual_review_required),or(compensation_status.is.null,compensation_status.not.in.(pending_retry,retrying))),and(status.eq.processing,manual_retry_count.gt.0)))";
export const categoryQueries: Record<OrderFilter, string> = {
  all: visiblePaymentOrders,
  unfulfilled: "status.eq.manual_review_required,and(status.eq.failed,or(compensation_status.is.null,compensation_status.not.in.(pending_retry,retrying)))",
  processing: "status.in.(paid,processing),and(status.eq.failed,compensation_status.in.(pending_retry,retrying))",
  renewed: "status.eq.processed",
  refund_pending: "status.eq.refund_pending",
  refunded: "status.eq.refunded",
  reversed: "status.eq.payment_reversed",
};

export function getOrderCategory(order: { status: string; compensation_status?: string | null }): OrderCategory {
  if (order.status === "payment_reversed") return "reversed";
  if (order.status === "refunded") return "refunded";
  if (order.status === "refund_pending") return "refund_pending";
  if (order.status === "processed") return "renewed";
  if (order.status === "manual_review_required" ||
      (order.status === "failed" && !["pending_retry", "retrying"].includes(order.compensation_status || ""))) return "unfulfilled";
  return "processing";
}

export type AdminPaymentOrder = {
  id: string; order_kind: string; user_id: string; run_id: string | null;
  store_id: string | null; renew_id: string | null; price_id: string | null;
  stripe_session_id: string | null; stripe_payment_intent_id: string | null;
  status: string; compensation_status: string | null; compensation_note: string | null;
  amount_total: number | null; currency: string | null; paid_at: string | null;
  created_at: string; updated_at: string; processed_at: string | null;
  retry_count: number | null; manual_retry_count: number | null; next_retry_at: string | null;
  last_retry_at: string | null; error: string | null; refund_reason: string | null;
  refunded_at: string | null; refund_started_at: string | null; provider_refund_id: string | null;
  provider_refund_status: string | null; stripe_refund_id: string | null;
  renewal_applied_at: string | null; build_started_at: string | null;
  checkout_source?: "web" | "pwa" | null; merchant_name?: string | null;
  fulfillment_state?: "applied" | "missing" | "reversed" | "unknown";
  unpaid_closed_at?: string | null; payment_reversed_at?: string | null; provider_reversal_event_id?: string | null;
  reversal_cloud_state?: "blocked" | "reversed" | "review" | null;
  renewal_start_at?: string | null; renewal_end_at?: string | null; reversal_eligible?: boolean;
};
