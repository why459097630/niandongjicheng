import { appCloud, cloudRpc } from "@/lib/build/appCloud";
import { getPayPalCapture, getPayPalOrder, readPayPalPaidAt, getPayPalMode } from "@/lib/paypal/client";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { createAdminClient } from "@/lib/supabase/admin";
import { unpaidCheckoutCanClose } from "./renewalPaymentState";
import { getOrderById, type StripeOrderRecord } from "@/lib/stripe/orders";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { getPayPalOrderPrice } from "@/lib/paypal/orderPrice";

const minute = 60000;
const iso = (time: number) => new Date(time).toISOString();

export async function closeCloudHold(orderId: string, storeId: string) {
  await cloudRpc("ndjc_close_unpaid_renewal", { p_order_id: orderId, p_store_id: storeId });
  const { error } = await createAdminClient().from("web_stripe_orders")
    .update({ unpaid_cloud_closed_at: iso(Date.now()) }).eq("id", orderId).not("unpaid_closed_at", "is", null);
  if (error) throw new Error(error.message);
}

// Close the local capture path first. A late verified capture is sent to manual
// review; it must never silently grant an entitlement after the guard is set.
export async function closeCheckout(order: StripeOrderRecord, uncertain: boolean) {
  if (!order.store_id) return false;
  const db = createAdminClient();
  const now = iso(Date.now());
  let query = db.from("web_stripe_orders").update({
    status: uncertain ? "manual_review_required" : "canceled",
    compensation_status: uncertain ? "manual_review_required" : "none",
    unpaid_closed_at: now, canceled_at: uncertain ? null : now, next_capture_check_at: uncertain ? now : null,
    compensation_note: uncertain ? "支付结果未知，请核对 PayPal，禁止自动续期或重复扣款。" : "未扣款订单已关闭。",
    ...(uncertain ? { manual_review_required_at: now } : {}),
  }).eq("id", order.id).eq("status", "checkout_created").eq("updated_at", order.updated_at)
    .is("paid_at", null).is("stripe_payment_intent_id", null);
  query = order.capture_attempted_at ? query.eq("capture_attempted_at", order.capture_attempted_at)
    : query.is("capture_attempted_at", null);
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;
  // If this second database is unavailable the close-sync queue retries it.
  await closeCloudHold(order.id, order.store_id);
  return true;
}

async function inspectCheckout(order: StripeOrderRecord) {
  if (!matchesRenewalEnvironment(order) || !order.store_id || !order.stripe_session_id || !order.price_id?.startsWith("paypal:") ||
      order.status !== "checkout_created" || order.paid_at) return false;
  const age = Date.now() - Date.parse(order.capture_attempted_at || order.created_at);
  if (age < (order.capture_attempted_at ? 5 : 30) * minute) return false;
  let provider;
  try { provider = await getPayPalOrder(order.stripe_session_id); }
  catch (error) {
    if (age >= 24 * 60 * minute) return closeCheckout(order, true);
    throw error;
  }
  const captures = (provider.purchase_units || []).flatMap(unit => unit.payments?.captures || []);
  if (provider.status === "COMPLETED" && captures.some(c => c.status === "COMPLETED")) {
    try {
      await completePayPalOrder(order.stripe_session_id, "renew_cloud", provider);
    } catch (error) {
      if (age >= 24 * 60 * minute) return closeCheckout(order, true);
      throw error;
    }
    return false;
  }
  if (unpaidCheckoutCanClose(provider, Boolean(order.capture_attempted_at))) return closeCheckout(order, false);
  if (age >= 24 * 60 * minute) return closeCheckout(order, true);
  return false;
}

export async function recoverRenewalCheckouts() {
  const db = createAdminClient();
  const now = iso(Date.now());
  const cutoff = iso(Date.now() - 30 * minute);
  const { data: rows, error } = await db.from("web_stripe_orders").select("*")
    .eq("order_kind", "renew_cloud").eq("status", "checkout_created")
    .or(`payment_environment.is.null,payment_environment.eq.${getPayPalMode()}`)
    .or(`created_at.lt.${cutoff},capture_attempted_at.not.is.null`)
    .or(`next_capture_check_at.is.null,next_capture_check_at.lte.${now}`)
    .order("next_capture_check_at", { ascending: true, nullsFirst: true }).order("created_at").limit(3);
  if (error) throw new Error(error.message);
  let closed = 0;
  for (const row of rows || []) {
    const { data: claim, error: claimError } = await db.from("web_stripe_orders")
      .update({ next_capture_check_at: iso(Date.now() + 30 * minute) })
      .eq("id", row.id).eq("status", "checkout_created").eq("updated_at", row.updated_at)
      .or(`next_capture_check_at.is.null,next_capture_check_at.lte.${now}`).select("*").maybeSingle();
    if (claimError) throw new Error(claimError.message);
    if (!claim) continue;
    try { if (await inspectCheckout(claim)) closed++; }
    catch (error) { console.error("Renewal checkout check deferred", row.id, error); }
  }
  return closed;
}

export async function recoverUnpaidRenewalHolds() {
  const cloud = appCloud();
  const now = iso(Date.now());
  const cutoff = iso(Date.now() - 30 * minute);
  const { data: holds, error } = await cloud.from("ndjc_renewal_holds")
    .select("order_id,store_id").is("paid_at", null).lt("created_at", cutoff)
    .or(`next_check_at.is.null,next_check_at.lte.${now}`)
    .order("next_check_at", { ascending: true, nullsFirst: true }).order("created_at").limit(3);
  if (error) throw new Error(error.message);
  let closed = 0;
  for (const hold of holds || []) {
    const { data: claim, error: claimError } = await cloud.from("ndjc_renewal_holds")
      .update({ next_check_at: iso(Date.now() + 30 * minute) })
      .eq("order_id", hold.order_id).eq("store_id", hold.store_id).is("paid_at", null)
      .or(`next_check_at.is.null,next_check_at.lte.${now}`).select("order_id").maybeSingle();
    if (claimError) throw new Error(claimError.message);
    if (!claim) continue;
    try {
      const order = await getOrderById(hold.order_id);
      if (!order || order.order_kind !== "renew_cloud" || order.store_id !== hold.store_id) continue;
      if (order.unpaid_closed_at) { await closeCloudHold(order.id, hold.store_id); closed++; }
      else if (await inspectCheckout(order)) closed++;
    } catch (error) { console.error("Unpaid renewal hold check deferred", hold.order_id, error); }
  }
  // Retry the cross-database close even if the hold was never created.
  const { data: pending, error: pendingError } = await createAdminClient().from("web_stripe_orders")
    .select("id,store_id").eq("order_kind", "renew_cloud").not("unpaid_closed_at", "is", null)
    .is("unpaid_cloud_closed_at", null).order("updated_at").limit(3);
  if (pendingError) throw new Error(pendingError.message);
  for (const row of pending || []) {
    if (!row.store_id) continue;
    try { await closeCloudHold(row.id, row.store_id); }
    catch (error) {
      console.error("Renewal close sync deferred", row.id, error);
      await createAdminClient().from("web_stripe_orders").update({ updated_at: iso(Date.now()) })
        .eq("id", row.id).is("unpaid_cloud_closed_at", null);
    }
  }
  // An uncertain capture can arrive after local closure, even without a webhook.
  const { data: late, error: lateError } = await createAdminClient().from("web_stripe_orders")
    .select("id,stripe_session_id,payment_environment").eq("order_kind", "renew_cloud")
    .or(`payment_environment.is.null,payment_environment.eq.${getPayPalMode()}`).eq("status", "manual_review_required")
    .not("unpaid_closed_at", "is", null).is("paid_at", null).not("stripe_session_id", "is", null)
    .or(`next_capture_check_at.is.null,next_capture_check_at.lte.${now}`)
    .order("next_capture_check_at", { ascending: true, nullsFirst: true }).limit(3);
  if (lateError) throw new Error(lateError.message);
  for (const row of late || []) {
    const { data: claimed, error: claimError } = await createAdminClient().from("web_stripe_orders")
      .update({ next_capture_check_at: iso(Date.now() + 6 * 60 * minute) }).eq("id", row.id)
      .eq("status", "manual_review_required").is("paid_at", null)
      .or(`next_capture_check_at.is.null,next_capture_check_at.lte.${now}`).select("id").maybeSingle();
    if (claimError || !claimed) continue;
    try {
      const order = await getOrderById(row.id);
      if (!order || !matchesRenewalEnvironment(order)) continue;
      const provider = await getPayPalOrder(row.stripe_session_id);
      const capture = provider.purchase_units?.[0]?.payments?.captures?.[0];
      if (provider.status === "COMPLETED" && capture?.status === "COMPLETED" && capture.id) {
        const verified = await getPayPalCapture(capture.id);
        const price = getPayPalOrderPrice(order);
        if (verified.status === "COMPLETED" && verified.amount?.currency_code?.toUpperCase() === price.currency &&
            Math.round(Number(verified.amount?.value) * 100) === price.amountCents) {
          await recordLateRenewalCapture(row.id, capture.id, readPayPalPaidAt(verified));
        }
      }
    } catch (error) { console.error("Late renewal check deferred", row.id, error); }
  }
  return closed;
}

export async function recordLateRenewalCapture(orderId: string, captureId: string, paidAt: string) {
  const { data, error } = await createAdminClient().from("web_stripe_orders").update({
    status: "manual_review_required", compensation_status: "manual_review_required",
    stripe_payment_intent_id: captureId, paid_at: paidAt, next_capture_check_at: null,
    compensation_note: "订单关闭后收到付款，请核对并退款。禁止补发。",
  }).eq("id", orderId).in("status", ["canceled", "manual_review_required"])
    .not("unpaid_closed_at", "is", null).is("paid_at", null).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}
