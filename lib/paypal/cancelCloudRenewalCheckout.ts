import { getPayPalOrder } from "@/lib/paypal/client";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { getOrderById } from "@/lib/stripe/orders";
import { closeCheckout, closeCloudHold } from "@/lib/payments/renewalPaymentRecovery";
import { userCanCancelRenewal } from "@/lib/payments/renewalPaymentState";

export async function cancelCloudRenewalCheckout(orderId: string, storeId: string, userId: string) {
  const order = await getOrderById(orderId);
  if (!order || order.order_kind !== "renew_cloud" || order.store_id !== storeId || order.user_id !== userId) {
    throw new RenewalRequestError(404, "Renewal order not found.");
  }
  if (order.status === "canceled" && order.unpaid_closed_at && !order.paid_at && !order.stripe_payment_intent_id) {
    if (!order.unpaid_cloud_closed_at) await closeCloudHold(order.id, storeId);
    return;
  }
  if (!matchesRenewalEnvironment(order) || !order.stripe_session_id || order.status !== "checkout_created" ||
      order.capture_attempted_at || order.paid_at || order.stripe_payment_intent_id) {
    throw new RenewalRequestError(409, "This payment cannot be canceled. Refresh its status.");
  }
  const provider = await getPayPalOrder(order.stripe_session_id);
  if (provider.id !== order.stripe_session_id || !userCanCancelRenewal(order, provider)) {
    throw new RenewalRequestError(409, "This payment cannot be canceled. Refresh its status.");
  }
  // The conditional update also checks the capture claim and the current row version.
  if (!await closeCheckout(order, false)) {
    throw new RenewalRequestError(409, "The payment changed. Refresh its status.");
  }
}
