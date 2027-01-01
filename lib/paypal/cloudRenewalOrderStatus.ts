import { getPayPalOrder } from "@/lib/paypal/client";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";
import { closeCloudHold } from "@/lib/payments/renewalPaymentRecovery";
import { userCanCancelRenewal } from "@/lib/payments/renewalPaymentState";
import { readCheckoutState } from "@/lib/payments/renewalCheckoutView";
import { getOrderById } from "@/lib/stripe/orders";

export async function readCloudRenewalOrderStatus(orderId: string, storeId: string, userId: string, completeApproved = true) {
  const order = await getOrderById(orderId);
  if (!order || order.order_kind !== "renew_cloud" || order.store_id !== storeId || order.user_id !== userId) {
    throw new RenewalRequestError(404, "Renewal order not found.");
  }
  if (order.status === "payment_reversed") return { status: "manual_review_required", paymentReversed: true, checkoutState: "reversed" };
  if (order.status === "canceled" && order.unpaid_closed_at && !order.unpaid_cloud_closed_at) {
    await closeCloudHold(order.id, storeId);
  }
  let current = order;
  let approvalUrl: string | undefined;
  if (order.status === "checkout_created" && order.stripe_session_id && matchesRenewalEnvironment(order)) {
    const paypal = await getPayPalOrder(order.stripe_session_id);
    if (paypal.id !== order.stripe_session_id) throw new Error("PayPal order mismatch.");
    if (userCanCancelRenewal(order, paypal)) {
      approvalUrl = paypal.links?.find(link => link.rel === "approve" || link.rel === "payer-action")?.href;
    }
    if (completeApproved && (paypal.status === "APPROVED" || paypal.status === "COMPLETED")) {
      await completePayPalOrder(order.stripe_session_id, "renew_cloud", paypal.status === "COMPLETED" ? paypal : undefined);
      current = await getOrderById(order.id) || order;
    }
  }
  const checkoutState = await readCheckoutState(current);
  return { status: current.status === "processed" && checkoutState !== "processed" ? "verification_pending" : current.status,
    checkoutState, approvalUrl, renewId: current.renew_id };
}
