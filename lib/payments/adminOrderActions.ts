import { getOrderCategory, type AdminPaymentOrder } from "./adminOrders";
import { canStartRefund, getPaymentProvider } from "./orderSafety";
import { isFinalPaidReview } from "./renewalPresentation";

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
  const canRefund = Boolean(getPaymentProvider(order) && order.stripe_payment_intent_id &&
    canStartRefund(order) && (!renewal || (isFinalPaidReview(order) && order.fulfillment_state === "missing")));

  return {
    canRenew: canRetryOrder && order.order_kind === "renew_cloud" && !needsFinalization,
    canRefund,
    otherRetry: canRetryOrder && needsFinalization ? "finalize" as const :
      canRetryOrder && order.order_kind !== "renew_cloud" ? "retry" as const : null,
  };
}
