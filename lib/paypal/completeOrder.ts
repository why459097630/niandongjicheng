import { createAdminClient } from "@/lib/supabase/admin";
import {
  getOrderBySessionId, markOrderPaidBySession, syncOrderCheckoutSnapshot, recordPayPalCaptureAttempt,
} from "@/lib/stripe/orders";
import { processStripeOrderById } from "@/lib/stripe/compensation";
import { capturePayPalOrder, getPayPalOrder, getPayPalCapture, readPayPalPaidAt, readPayPalCaptureSnapshot, type PayPalCaptureResponse } from "@/lib/paypal/client";
import {
  getPayPalPriceMarker,
} from "@/lib/paypal/pricing";
import { getPayPalOrderPrice } from "@/lib/paypal/orderPrice";
import { requireRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { cloudRpc } from "@/lib/build/appCloud";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";

export async function completePayPalOrder(paypalOrderId: string, expectedKind?: string, completedCapture?: PayPalCaptureResponse) {
  if (!paypalOrderId) throw new RenewalRequestError(400, "PayPal order ID is required.");
  const order = await getOrderBySessionId(paypalOrderId);
  if (!order) throw new RenewalRequestError(404, "PayPal order was not found.");
  if (expectedKind && expectedKind !== order.order_kind) {
    throw new RenewalRequestError(400, "PayPal order kind mismatch.");
  }
  const result = (status: string, processed: boolean) => ({
    ok: true, processed, orderId: order.id, orderStatus: status, runId: order.run_id,
    storeId: order.store_id, renewId: order.renew_id,
  });
  if (order.status === "processed") return result(order.status, true);
  if (order.status === "processing" || order.status === "paid") {
    const processed = await processStripeOrderById(order.id, "initial");
    return result(processed.status, processed.status === "processed");
  }
  if (order.status !== "checkout_created") {
    throw new RenewalRequestError(409, "This order cannot be captured.");
  }
  requireRenewalEnvironment(order);
  const price = getPayPalOrderPrice(order);
  let approvedCapture = completedCapture;
  if (order.order_kind === "renew_cloud") {
    if (!order.store_id) throw new RenewalRequestError(400, "Renewal store is missing.");
    const providerOrder = completedCapture || await getPayPalOrder(paypalOrderId);
    if (providerOrder.status !== "APPROVED" && providerOrder.status !== "COMPLETED") {
      throw new RenewalRequestError(409, "PayPal approval is required.");
    }
    if (providerOrder.status === "COMPLETED") approvedCapture = providerOrder;
    await cloudRpc("ndjc_begin_cloud_renewal", { p_order_id: order.id, p_store_id: order.store_id });
  }
  if (!approvedCapture) {
    if (order.order_kind === "renew_cloud") {
      const { data: claimed, error } = await createAdminClient().rpc("ndjc_claim_renew_capture", {
        p_order_id: order.id, p_store_id: order.store_id,
      });
      if (error) throw new Error(error.message);
      if (!claimed) throw new RenewalRequestError(409, "Another renewal payment is being checked.");
    } else {
      await recordPayPalCaptureAttempt(order.id);
    }
  }
  const captured = approvedCapture || await capturePayPalOrder(paypalOrderId, "c-" + order.id);
  const snapshot = readPayPalCaptureSnapshot({
    capturedOrder: captured, expectedCurrency: price.currency, expectedAmountCents: price.amountCents,
  });
  if (order.order_kind === "renew_cloud") {
    const capture = await getPayPalCapture(snapshot.paypalCaptureId);
    if (capture.status !== "COMPLETED" || capture.amount?.currency_code?.toUpperCase() !== price.currency.toUpperCase() ||
        Math.round(Number(capture.amount?.value) * 100) !== price.amountCents) {
      throw new Error("PayPal capture evidence mismatch.");
    }
    snapshot.paidAt = readPayPalPaidAt(capture);
  }
  await syncOrderCheckoutSnapshot({
    orderId: order.id, stripeSessionId: paypalOrderId,
    stripePaymentIntentId: snapshot.paypalCaptureId, amountSubtotal: snapshot.amountSubtotal,
    amountTotal: snapshot.amountTotal, currency: snapshot.currency,
    priceId: getPayPalPriceMarker({ kind: order.order_kind, renewId: order.renew_id }),
    checkoutCompletedAt: snapshot.checkoutCompletedAt, paidAt: snapshot.paidAt,
  });
  const paid = await markOrderPaidBySession({
    stripeSessionId: paypalOrderId, stripePaymentIntentId: snapshot.paypalCaptureId, paidAt: snapshot.paidAt,
  });
  const processed = await processStripeOrderById(paid.id, "initial");
  return result(processed.status, processed.status === "processed");
}
