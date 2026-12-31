import { createAdminClient } from "@/lib/supabase/admin";
import { cloudRpc } from "@/lib/build/appCloud";
import { readProviderRefund } from "@/lib/payments/refundProvider";
import { reconcileRefund } from "@/lib/payments/refundService";
import { requireRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { matchesFullRefund } from "@/lib/payments/orderSafety";

// Called only after the provider's webhook signature has been verified.
export async function recordExternalPayPalRefund(captureId: string, refundId: string) {
  const db = createAdminClient();
  const { data: order, error } = await db.from("web_stripe_orders").select("*")
    .eq("stripe_payment_intent_id", captureId).eq("order_kind", "renew_cloud").maybeSingle();
  if (error) throw new Error(error.message);
  if (!order || !String(order.price_id || "").startsWith("paypal:")) return;
  requireRenewalEnvironment(order);
  if (order.status === "refunded" || order.status === "payment_reversed") return;
  if (order.provider_refund_id && order.provider_refund_id !== refundId) {
    await db.from("web_stripe_orders").update({
      compensation_note: "收到另一笔退款通知，请人工核对全部退款。",
      provider_refund_status: "amount_mismatch",
    }).eq("id", order.id).eq("status", order.status);
    return;
  }
  const refund = await readProviderRefund("paypal", refundId);
  const matches = matchesFullRefund(order, refund);
  const { data: updated, error: updateError } = await db.from("web_stripe_orders").update({
    status: "refund_pending", compensation_status: "refund_pending",
    refund_started_at: order.refund_started_at || new Date().toISOString(),
    provider_refund_id: refund.id, provider_refund_status: matches ? refund.status.toLowerCase() : "amount_mismatch",
    next_retry_at: null, compensation_note: matches ? "Provider refund received; verifying." : "部分退款或金额不匹配，请人工核对。",
  }).eq("id", order.id).eq("status", order.status).select("id").maybeSingle();
  if (updateError) throw new Error(updateError.message);
  if (!updated) throw new Error("Order changed; retry refund notification.");
  // Block fulfillment even when the provider refund is still pending.
  if (order.store_id) {
    try { await cloudRpc("ndjc_lock_renewal_refund", { p_order_id: order.id, p_store_id: order.store_id }); }
    catch {
      await db.from("web_stripe_orders").update({ compensation_note: "退款已通知，权益需人工核对，禁止补发。" })
        .eq("id", order.id).eq("status", "refund_pending");
      return;
    }
  }
  if (matches) await reconcileRefund(order.id);
}
