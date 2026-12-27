import { createAdminClient } from "@/lib/supabase/admin";
import { processStripeOrderById, runAutoCompensation } from "@/lib/stripe/compensation";
import { markOrderPaidBySession } from "@/lib/stripe/orders";
import { getPayPalOrder } from "@/lib/paypal/client";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { recoverUnpaidRenewalHolds, recoverRenewalCheckouts } from "@/lib/payments/renewalPaymentRecovery";
import { recoverPaymentReversals } from "@/lib/payments/paymentReversal";
import { reconcileRefund } from "@/lib/payments/refundService";

export async function recoverPayments() {
  let reversals = 0;
  let unpaidHolds = 0;
  try { reversals = await recoverPaymentReversals(); }
  catch (error) { console.error("Payment reversal recovery deferred", error); }
  try { unpaidHolds = await recoverRenewalCheckouts(); }
  catch (error) { console.error("Renewal checkout recovery deferred", error); }
  try { unpaidHolds += await recoverUnpaidRenewalHolds(); }
  catch (error) { console.error("Unpaid renewal recovery deferred", error); }
  const db = createAdminClient();
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  // An interrupted worker may have applied an external operation. Require review.
  const { data: stale, error: staleError } = await db.from("web_stripe_orders")
    .select("id,updated_at").eq("status", "processing").lt("updated_at", cutoff)
    .order("updated_at").limit(10);
  if (staleError) throw new Error(staleError.message);
  for (const order of stale || []) {
    const { error } = await db.from("web_stripe_orders").update({
      status: "manual_review_required", compensation_status: "manual_review_required",
      manual_review_required_at: new Date().toISOString(), next_retry_at: null,
      compensation_note: "处理超时，请核对已发放的权益后再操作。",
    }).eq("id", order.id).eq("status", "processing").eq("updated_at", order.updated_at);
    if (error) throw new Error(error.message);
  }
  // Only inspect captures explicitly initiated by the customer. Never charge here.
  const now = new Date().toISOString();
  const { data: captures, error: captureError } = await db.from("web_stripe_orders")
    .select("id,stripe_session_id,next_capture_check_at").eq("status", "checkout_created")
    .not("capture_attempted_at", "is", null).not("stripe_session_id", "is", null)
    .neq("order_kind", "renew_cloud")
    .lte("next_capture_check_at", now).order("next_capture_check_at").limit(3);
  if (captureError) throw new Error(captureError.message);
  for (const order of captures || []) {
    const { data: claimed, error } = await db.from("web_stripe_orders").update({
      next_capture_check_at: new Date(Date.now() + 5 * 60000).toISOString(),
    }).eq("id", order.id).eq("status", "checkout_created")
      .eq("next_capture_check_at", order.next_capture_check_at).select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!claimed) continue;
    try {
      const providerOrder = await getPayPalOrder(order.stripe_session_id);
      if (providerOrder.status === "COMPLETED") {
        await completePayPalOrder(order.stripe_session_id, undefined, providerOrder);
      }
    } catch (error) {
      console.error("PayPal capture recovery deferred", error);
    }
  }
  const paidCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  // Recover a verified payment snapshot saved before the status transition.
  const { data: snapshots, error: snapshotError } = await db.from("web_stripe_orders")
    .select("stripe_session_id,stripe_payment_intent_id,stripe_event_id,paid_at")
    .in("status", ["created", "checkout_created"]).not("paid_at", "is", null)
    .not("stripe_session_id", "is", null).not("stripe_payment_intent_id", "is", null)
    .lt("paid_at", paidCutoff).order("paid_at").limit(3);
  if (snapshotError) throw new Error(snapshotError.message);
  for (const order of snapshots || []) {
    await markOrderPaidBySession({
      stripeSessionId: order.stripe_session_id, stripePaymentIntentId: order.stripe_payment_intent_id,
      stripeEventId: order.stripe_event_id, paidAt: order.paid_at,
    });
  }
  const { data: paid, error: paidError } = await db.from("web_stripe_orders")
    .select("id").eq("status", "paid").lt("updated_at", paidCutoff).order("updated_at").limit(3);
  if (paidError) throw new Error(paidError.message);
  for (const order of paid || []) await processStripeOrderById(order.id, "initial");

  const retry = await runAutoCompensation(3);
  const replayCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: refunds, error: refundError } = await db.from("web_stripe_orders").select("id")
    .eq("status", "refund_pending")
    .or(`provider_refund_id.not.is.null,stripe_refund_id.not.is.null,refund_started_at.gte.${replayCutoff}`)
    .or("provider_refund_status.is.null,provider_refund_status.not.in.(failed,canceled,cancelled,denied,amount_mismatch,review_required)")
    .order("updated_at").limit(3);
  if (refundError) throw new Error(refundError.message);
  for (const order of refunds || []) await reconcileRefund(order.id);
  return { reversals, unpaidHolds, captures: captures?.length || 0, stale: stale?.length || 0, snapshots: snapshots?.length || 0, paid: paid?.length || 0, retries: retry.picked, refunds: refunds?.length || 0 };
}
