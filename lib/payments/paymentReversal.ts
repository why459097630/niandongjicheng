import { cloudRpc } from "@/lib/build/appCloud";
import { requireRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PayPalWebhookEvent } from "@/lib/paypal/client";
import { getOrderBySessionId } from "@/lib/stripe/orders";

export async function syncRenewalPaymentReversal(orderId: string, storeId: string) {
  const db = createAdminClient();
  const state = await cloudRpc("ndjc_handle_renewal_payment_reversal", { p_order_id: orderId, p_store_id: storeId });
  if (!["blocked", "reversed", "review"].includes(String(state))) throw new Error("Invalid reversal result.");
  const { error } = await db.from("web_stripe_orders").update({
    reversal_cloud_state: state, reversal_cloud_synced_at: new Date().toISOString(),
    compensation_note: state === "review" ? "支付已撤销，权益已使用或凭据不足，请人工核对。" :
      state === "reversed" ? "支付已撤销，已恢复该订单之前的权益。" : "支付已撤销，已禁止发放权益。",
  }).eq("id", orderId).eq("status", "payment_reversed");
  if (error) throw new Error(error.message);
  return state;
}

// Only call after PayPal signature verification.
export async function recordPayPalPaymentReversal(event: PayPalWebhookEvent) {
  const captureId = String(event.resource?.id || "").trim();
  const eventId = String(event.id || "").trim();
  if (!captureId || !eventId) throw new Error("Reversal reference missing.");
  const db = createAdminClient();
  const { data: matched, error } = await db.from("web_stripe_orders").select("*")
    .eq("stripe_payment_intent_id", captureId).maybeSingle();
  if (error) throw new Error(error.message);
  const sessionId = event.resource?.supplementary_data?.related_ids?.order_id;
  const order = matched || (sessionId ? await getOrderBySessionId(sessionId) : null);
  if (!order) throw new Error("Reversal order not found.");
  if (order.order_kind !== "renew_cloud" || !String(order.price_id || "").startsWith("paypal:")) return;
  requireRenewalEnvironment(order);
  if (!order.store_id || (order.stripe_payment_intent_id && order.stripe_payment_intent_id !== captureId) ||
      (sessionId && order.stripe_session_id !== sessionId)) throw new Error("Reversal order mismatch.");
  const currency = String(event.resource?.amount?.currency_code || "").toUpperCase();
  const amount = Math.round(Number(event.resource?.amount?.value) * 100);
  if (!currency || currency !== String(order.currency || "").toUpperCase() ||
      !Number.isSafeInteger(amount) || amount !== order.amount_total) throw new Error("Reversal amount mismatch.");
  if (order.status !== "payment_reversed") {
    const { data: updated, error: updateError } = await db.from("web_stripe_orders").update({
      status: "payment_reversed", compensation_status: "manual_review_required",
      payment_reversed_at: new Date().toISOString(), provider_reversal_event_id: eventId,
      stripe_payment_intent_id: captureId, next_retry_at: null, next_capture_check_at: null,
      compensation_note: "PayPal 已撤销付款，正在同步云端保护。",
    }).eq("id", order.id).eq("updated_at", order.updated_at).select("id").maybeSingle();
    if (updateError) throw new Error(updateError.message);
    if (!updated) throw new Error("Reversal order changed; retry notification.");
  }
  if (!order.reversal_cloud_synced_at) await syncRenewalPaymentReversal(order.id, order.store_id);
}

export async function recoverPaymentReversals() {
  const db = createAdminClient();
  const { data, error } = await db.from("web_stripe_orders").select("id,store_id")
    .eq("status", "payment_reversed").is("reversal_cloud_synced_at", null)
    .order("updated_at").limit(3);
  if (error) throw new Error(error.message);
  for (const order of data || []) {
    if (!order.store_id) continue;
    try { await syncRenewalPaymentReversal(order.id, order.store_id); }
    catch (error) {
      console.error("Payment reversal sync deferred", error);
      // Move failed checks to the back of the queue so one order cannot block others.
      const { error: updateError } = await db.from("web_stripe_orders").update({
        updated_at: new Date().toISOString(),
        compensation_note: "支付已撤销，云端同步失败，等待再次核对。",
      }).eq("id", order.id).eq("status", "payment_reversed").is("reversal_cloud_synced_at", null);
      if (updateError) console.error("Unable to schedule reversal retry", updateError);
    }
  }
  return data?.length || 0;
}
