import { createAdminClient } from "@/lib/supabase/admin";
import { getOrderById, type StripeOrderRecord } from "@/lib/stripe/orders";
import { getBuildRecordByRunId, insertOperationLog } from "@/lib/build/storage";
import { appCloud, cloudRpc } from "@/lib/build/appCloud";
import { canReplayRefund, canStartRefund, getPaymentProvider, getRefundOutcome, matchesFullRefund } from "@/lib/payments/orderSafety";
import { readProviderRefund, submitProviderRefund } from "@/lib/payments/refundProvider";

type RefundResult = { ok: boolean; status: "refunded" | "refund_pending" | "skipped"; error?: string };
const skipped = (error: string): RefundResult => ({ ok: false, status: "skipped", error });

async function fulfillmentExists(order: StripeOrderRecord): Promise<boolean> {
  if (order.renewal_applied_at || order.build_started_at) return true;
  if (order.order_kind === "renew_cloud") {
    const { data, error } = await appCloud().from("cloud_renewal_applications")
      .select("order_id").eq("order_id", order.id).maybeSingle();
    if (error) throw new Error("无法核对云端续费结果，请稍后再试。");
    return Boolean(data);
  }
  if (order.run_id) {
    const build = await getBuildRecordByRunId(createAdminClient(), order.run_id);
    return Boolean(build && ["queued", "running", "success"].includes(build.status));
  }
  return false;
}

async function prepareCloudRefund(order: StripeOrderRecord) {
  if (order.order_kind !== "renew_cloud") return;
  if (!order.store_id) throw new Error("商家 ID 缺失。");
  await cloudRpc("ndjc_lock_renewal_refund", { p_order_id: order.id, p_store_id: order.store_id });
}

async function logRefund(order: StripeOrderRecord, eventName: "payment_refund_started" | "payment_refunded", reason: string) {
  await insertOperationLog(createAdminClient(), {
    userId: order.user_id, runId: order.run_id, eventName,
    pagePath: "/api/admin/orders/refund",
    metadata: { orderId: order.id, storeId: order.store_id, reason },
  }).catch(() => null);
}

export async function startRefund(orderId: string, reason: string): Promise<RefundResult> {
  const order = await getOrderById(orderId);
  if (!order) return skipped("订单不存在。");
  if (order.status === "refunded") return { ok: true, status: "refunded" };
  if (order.status === "refund_pending") return reconcileRefund(orderId);
  const appliedRenewal = order.order_kind === "renew_cloud" && order.status === "processed" &&
    Boolean(order.paid_at && order.renewal_applied_at) && !order.refund_started_at &&
    !order.provider_refund_id && !order.stripe_refund_id;
  if (!reason.trim() || (!canStartRefund(order) && !appliedRenewal)) return skipped("此订单不允许发起退款，请先核对处理状态。");
  if (!getPaymentProvider(order) || !order.stripe_payment_intent_id || !order.amount_total || !order.currency) {
    return skipped("缺少可核对的支付信息，请人工检查。");
  }
  const db = createAdminClient();
  if (!appliedRenewal && await fulfillmentExists(order)) return skipped("订单权益已发放或任务已开始，请人工核对。");
  const { data, error } = await db.from("web_stripe_orders").update({
    status: "refund_pending", compensation_status: "refund_pending",
    refund_started_at: new Date().toISOString(), refund_reason: reason.trim().slice(0, 500),
    compensation_note: "Refund requested.", next_retry_at: null,
  }).eq("id", order.id).eq("updated_at", order.updated_at)
    .in("status", appliedRenewal ? ["processed"] : ["failed", "manual_review_required"])
    .is("refund_started_at", null).is("provider_refund_id", null)
    .is("stripe_refund_id", null).is("build_started_at", null)
    .select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return skipped("订单状态已变化，请刷新后重试。");
  await logRefund(order, "payment_refund_started", reason.trim().slice(0, 500));
  return reconcileRefund(orderId);
}

export async function reconcileRefund(orderId: string): Promise<RefundResult> {
  const order = await getOrderById(orderId);
  if (!order) return skipped("订单不存在。");
  if (order.status === "refunded") return { ok: true, status: "refunded" };
  if (order.status !== "refund_pending") return skipped("订单不在退款处理中。");
  const provider = getPaymentProvider(order);
  const paymentId = order.stripe_payment_intent_id;
  const refundId = order.provider_refund_id || order.stripe_refund_id;
  if (!provider || !paymentId) return skipped("无法识别支付平台，请人工核对。");
  if (!refundId && !canReplayRefund(order.refund_started_at)) {
    return skipped("缺少退款编号或已超过安全重试时间，请在支付平台人工核对。");
  }
  const db = createAdminClient();
  let stage = "prepare_cloud_refund";
  try {
    if (order.order_kind === "renew_cloud") {
      await prepareCloudRefund(order);
    } else if (!refundId) {
      stage = "check_fulfillment";
      if (await fulfillmentExists(order)) return skipped("订单权益已发放或任务已开始，请人工核对。");
    }
    // A stable provider idempotency key makes a lost response safe to replay.
    stage = refundId ? "read_provider_refund" : "submit_provider_refund";
    const snapshot = refundId
      ? await readProviderRefund(provider, refundId)
      : await submitProviderRefund(provider, paymentId, order.id);
    const matches = matchesFullRefund(order, snapshot);
    const outcome = getRefundOutcome(snapshot.status);
    const completed = matches && outcome === "completed";
    const note = !matches ? "退款金额或币种不匹配，请人工核对。"
      : outcome === "failed" ? "支付平台报告退款失败，请人工核对。"
      : completed ? "Refund completed." : "支付平台正在处理退款。";
    stage = "save_provider_refund";
    let update = db.from("web_stripe_orders").update({
      provider_refund_id: snapshot.id, provider_refund_status: matches ? snapshot.status.toLowerCase() : "amount_mismatch",
      ...(provider === "stripe" ? { stripe_refund_id: snapshot.id } : {}),
      status: "refund_pending", compensation_status: "refund_pending",
      compensation_note: note, error: matches && outcome !== "failed" ? null : note,
    }).eq("id", order.id).eq("status", "refund_pending");
    update = order.provider_refund_id
      ? update.eq("provider_refund_id", order.provider_refund_id)
      : update.is("provider_refund_id", null);
    const { data, error } = await update.select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      const current = await getOrderById(order.id);
      return { ok: true, status: current?.status === "refunded" ? "refunded" : "refund_pending" };
    }
    if (completed) {
      if (order.order_kind === "renew_cloud") {
        stage = "complete_cloud_refund";
        await cloudRpc("ndjc_complete_renewal_refund", { p_order_id: order.id, p_store_id: order.store_id });
      }
      stage = "finish_order";
      const { data: finished, error: finishError } = await db.from("web_stripe_orders").update({
        status: "refunded", compensation_status: "refunded", compensation_note: "Refund completed.",
        refunded_at: new Date().toISOString(), next_retry_at: null, error: null,
      }).eq("id", order.id).eq("status", "refund_pending").eq("provider_refund_id", snapshot.id)
        .select("id").maybeSingle();
      if (finishError) throw new Error(finishError.message);
      if (finished) await logRefund(order, "payment_refunded", order.refund_reason || "");
    }
    if (!matches || outcome === "failed") return { ok: false, status: "refund_pending", error: note };
    return { ok: true, status: completed ? "refunded" : "refund_pending" };
  } catch (error) {
    // Log only a bounded, redacted message. Never log tokens or provider response bodies.
    let message = error instanceof Error ? error.message : "Unknown error";
    for (const secret of [process.env.PAYPAL_CLIENT_SECRET, process.env.STRIPE_SECRET_KEY,
      process.env.APP_CLOUD_SUPABASE_SECRET_KEY, process.env.WEB_SUPABASE_SERVICE_ROLE_KEY]) {
      if (secret) message = message.split(secret).join("[redacted]");
    }
    message = message.replace(/(?:Bearer|Basic)\s+\S+/gi, "[redacted]")
      .replace(/(?:sb_secret_|sk_(?:live|test)_)[a-z0-9_-]+/gi, "[redacted]")
      .replace(/eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+/gi, "[redacted]")
      .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[redacted]").slice(0, 240);
    const cause = error instanceof Error ? error.cause : undefined;
    const rawCode = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
    const causeCode = typeof rawCode === "string" && /^[a-z0-9_]{1,80}$/i.test(rawCode) ? rawCode : undefined;
    console.error("NDJC refund reconciliation failed", { orderId: order.id, provider, stage, message, causeCode });
    // The provider may have accepted the request even if its response was lost.
    await db.from("web_stripe_orders").update({
      compensation_note: "退款结果待核对，请查询支付平台状态。",
    }).eq("id", order.id).eq("status", "refund_pending");
    return { ok: false, status: "refund_pending", error: "退款结果待核对，请稍后查询状态。" };
  }
}
