import { appCloud, cloudRpc } from "@/lib/build/appCloud";
import { getPayPalOrder } from "@/lib/paypal/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { unpaidCheckoutCanClose } from "./renewalPaymentState";
import { getOrderById } from "@/lib/stripe/orders";

export async function recoverUnpaidRenewalHolds() {
  const cloud = appCloud();
  const db = createAdminClient();
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - 30 * 60000).toISOString();
  const { data: holds, error } = await cloud.from("ndjc_renewal_holds")
    .select("order_id,store_id").is("paid_at", null).lt("created_at", cutoff)
    .or(`next_check_at.is.null,next_check_at.lte.${now}`)
    .order("next_check_at", { ascending: true, nullsFirst: true }).order("created_at").limit(3);
  if (error) throw new Error(error.message);
  let closed = 0;
  for (const hold of holds || []) {
    const { data: claim, error: claimError } = await cloud.from("ndjc_renewal_holds")
      .update({ next_check_at: new Date(Date.now() + 30 * 60000).toISOString() })
      .eq("order_id", hold.order_id).eq("store_id", hold.store_id).is("paid_at", null)
      .or(`next_check_at.is.null,next_check_at.lte.${now}`).select("order_id").maybeSingle();
    if (claimError) throw new Error(claimError.message);
    if (!claim) continue;
    try {
      const order = await getOrderById(hold.order_id);
      if (!order || order.order_kind !== "renew_cloud" || order.store_id !== hold.store_id) continue;
      if (order.status === "canceled" && order.unpaid_closed_at) {
        await cloudRpc("ndjc_close_unpaid_renewal", { p_order_id: order.id, p_store_id: hold.store_id });
        closed++; continue;
      }
      if (order.status !== "checkout_created" || order.paid_at || order.stripe_payment_intent_id ||
          !order.stripe_session_id || !order.price_id?.startsWith("paypal:")) continue;
      const provider = await getPayPalOrder(order.stripe_session_id);
      if (!unpaidCheckoutCanClose(provider, Boolean(order.capture_attempted_at))) continue;
      let update = db.from("web_stripe_orders").update({
        status: "canceled", unpaid_closed_at: now, canceled_at: now, next_capture_check_at: null,
        compensation_note: "未扣款订单已关闭，正在释放云端占用。",
      }).eq("id", order.id).eq("status", "checkout_created").eq("updated_at", order.updated_at)
        .is("paid_at", null).is("stripe_payment_intent_id", null);
      update = order.capture_attempted_at ? update.eq("capture_attempted_at", order.capture_attempted_at) :
        update.is("capture_attempted_at", null);
      const { data: canceled, error: closeError } = await update.select("id").maybeSingle();
      if (closeError) throw new Error(closeError.message);
      if (!canceled) continue;
      await cloudRpc("ndjc_close_unpaid_renewal", { p_order_id: order.id, p_store_id: hold.store_id });
      closed++;
    } catch (error) { console.error("Unpaid renewal hold check deferred", error); }
  }
  return closed;
}

// A late verified capture after a local unpaid closure needs review, never automatic fulfillment.
export async function recordLateRenewalCapture(orderId: string, captureId: string) {
  const db = createAdminClient();
  const now = new Date().toISOString();
  const { data, error } = await db.from("web_stripe_orders").update({
    status: "manual_review_required", compensation_status: "manual_review_required",
    stripe_payment_intent_id: captureId, paid_at: now, next_capture_check_at: null,
    compensation_note: "订单关闭后收到付款，请核对并退款。禁止补发。",
  }).eq("id", orderId).eq("status", "canceled").not("unpaid_closed_at", "is", null)
    .is("paid_at", null).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}
