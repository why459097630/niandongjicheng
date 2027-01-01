import { appCloud } from "@/lib/build/appCloud";
import { createAdminClient } from "@/lib/supabase/admin";
import type { StripeOrderRecord } from "@/lib/stripe/orders";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { renewalPresentation, summarizeRenewals, type RenewalReceiptEvidence, type RenewalOrderEvidence } from "./renewalPresentation";

export function checkoutState(order: StripeOrderRecord, receipt: RenewalReceiptEvidence | null) {
  const presentation = renewalPresentation(order, receipt, true);
  if (presentation === "refunded") return order.status === "refunded" || order.refunded_at ? "refunded" : "reversed";
  if (order.status === "refund_pending") return "refund_pending";
  if (presentation === "applied") return receipt?.renew_id === order.renew_id && receipt.applied_at && Number.isFinite(Date.parse(receipt.applied_at)) ? "processed" : "verification_pending";
  if (presentation === "failed") return "renewal_failed";
  if (presentation === "unknown") return "verification_pending";
  if (presentation === "unpaid") {
    if (!order.capture_attempted_at && !order.paid_at && !order.stripe_payment_intent_id &&
      (order.status === "canceled" || (order.unpaid_closed_at && order.unpaid_cloud_closed_at))) return "closed_unpaid";
    if (!matchesRenewalEnvironment(order)) return order.capture_attempted_at || order.paid_at || order.stripe_payment_intent_id ? "verification_pending" : "closed_unpaid";
    if (order.status === "checkout_created" && !order.capture_attempted_at) return "checkout_created";
    return "verification_pending";
  }
  return "processing";
}
export async function readCheckoutState(order: StripeOrderRecord) {
  const {data, error} = await appCloud().from("cloud_renewal_applications")
    .select("order_id,store_id,renew_id,applied_at,reversed_at").eq("order_id",order.id).eq("store_id",order.store_id!).maybeSingle();
  if (error) throw new Error("Unable to verify renewal.");
  return checkoutState(order, data as RenewalReceiptEvidence | null);
}
export async function readRenewalView(storeId: string, userId: string, includeUnpaidCheckout = false) {
  const db = createAdminClient();
  const cloud = appCloud();
  const orders: StripeOrderRecord[] = [], receipts: RenewalReceiptEvidence[] = [];
  for (let start=0;;start+=500) {
    const {data,error} = await db.from("web_stripe_orders")
      .select("id,store_id,order_kind,renew_id,status,stripe_session_id,paid_at,stripe_payment_intent_id,compensation_status,refund_started_at,refunded_at,provider_refund_id,stripe_refund_id,payment_reversed_at,renewal_applied_at,unpaid_closed_at,unpaid_cloud_closed_at,capture_attempted_at,payment_environment,amount_total,currency").eq("store_id",storeId).eq("user_id",userId).eq("order_kind","renew_cloud")
      .order("id").range(start,start+499);
    if (error) throw new Error("Unable to verify renewal payments.");
    orders.push(...(data || []) as StripeOrderRecord[]);
    if ((data || []).length < 500) break;
  }
  for (let start=0;;start+=500) {
    const {data,error} = await cloud.from("cloud_renewal_applications")
      .select("order_id,store_id,renew_id,applied_at,reversed_at").eq("store_id",storeId)
      .order("order_id").range(start,start+499);
    if (error) throw new Error("Unable to verify renewal receipts.");
    receipts.push(...(data || []) as RenewalReceiptEvidence[]);
    if ((data || []).length < 500) break;
  }
  const summary = summarizeRenewals(orders as RenewalOrderEvidence[],receipts,true).get(storeId);
  const receiptMap = new Map(receipts.map(r=>[r.order_id,r]));
  const blocking = orders.filter(o=>Boolean(o.paid_at) && ["paid","processing","failed","manual_review_required","refund_pending"].includes(o.status))
    .sort((a,b)=>Date.parse(b.paid_at || "")-Date.parse(a.paid_at || ""))[0];
  const checkout = includeUnpaidCheckout ? orders.find(o => o.status === "checkout_created" && o.stripe_session_id && matchesRenewalEnvironment(o)) : undefined;
  const active = blocking || checkout;
  return { lastRenewal: summary?.lastRenewal || null, renewalFailed: summary?.renewalFailed || false,
    blockingOrder: active ? { orderId: active.id, renewId: active.renew_id, checkoutState: checkoutState(active,receiptMap.get(active.id)||null) } : null };
}
