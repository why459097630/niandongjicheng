import { getOrderCategory, type AdminPaymentOrder } from "./adminOrders";
import { canStartRefund, getPaymentProvider } from "./orderSafety";
import { canRequestRenewalRefund, isFinalPaidReview } from "./renewalPresentation";

export function getAdminOrderActions(order: AdminPaymentOrder) {
  const category = getOrderCategory(order);
  const renewal = order.order_kind === "renew_cloud";
  const canRetry = category === "unfulfilled" && !order.unpaid_closed_at && !order.refund_started_at && !order.provider_refund_id &&
    !order.stripe_refund_id && Boolean(order.paid_at) && (!renewal || isFinalPaidReview(order));
  const needsFinalization = (order.order_kind === "renew_cloud" &&
    (Boolean(order.renewal_applied_at) || order.fulfillment_state === "applied")) ||
    (order.order_kind === "generate_app" && Boolean(order.build_started_at));
  const canRetryOrder = canRetry && (order.order_kind !== "renew_cloud" ||
    order.fulfillment_state === "missing" || order.fulfillment_state === "applied");
  const renewalEvidence = order.fulfillment_state === "applied" ? order.reversal_eligible === true :
    order.fulfillment_state === "missing" && order.status !== "processed" && !order.renewal_applied_at;
  const canRefund = Boolean(getPaymentProvider(order) && order.stripe_payment_intent_id &&
    (renewal ? canRequestRenewalRefund(order) && renewalEvidence : canStartRefund(order)));

  return {
    canRenew: canRetryOrder && order.order_kind === "renew_cloud" && !needsFinalization,
    canRefund,
    otherRetry: canRetryOrder && needsFinalization ? "finalize" as const :
      canRetryOrder && order.order_kind !== "renew_cloud" ? "retry" as const : null,
  };
}
