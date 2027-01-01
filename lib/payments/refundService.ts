import { createAdminClient } from "@/lib/supabase/admin";
import { getOrderById, type StripeOrderRecord } from "@/lib/stripe/orders";
import { getBuildRecordByRunId, insertOperationLog } from "@/lib/build/storage";
import { appCloud, cloudRpc } from "@/lib/build/appCloud";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { canRequestRenewalRefund } from "@/lib/payments/renewalPresentation";
import { canReplayRefund, canStartRefund, getPaymentProvider, getRefundOutcome, matchesFullRefund } from "@/lib/payments/orderSafety";
import { readProviderRefund, submitProviderRefund, RefundReviewRequired, verifyPayPalRenewalCapture, readVerifiedPayPalRefund } from "@/lib/payments/refundProvider";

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

async function verifyRenewalRefundReceipt(order: StripeOrderRecord): Promise<boolean> {
  if (!order.store_id || !order.renew_id) return false;
  const { data, error } = await appCloud().from("cloud_renewal_applications")
    .select("order_id,store_id,renew_id,reversed_at").eq("order_id", order.id).maybeSingle();
  if (error) throw new Error("无法核对云端续费结果，请稍后再试。");
  if (data) {
    if (data.store_id !== order.store_id || data.renew_id !== order.renew_id || data.reversed_at) return false;
    try {
      await cloudRpc("ndjc_plan_renewal_refund", { p_order_id: order.id, p_store_id: order.store_id });
      return true;
    } catch { return false; }
  }
  return order.status !== "processed" && !order.renewal_applied_at;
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
  if (!matchesRenewalEnvironment(order)) return skipped("该订单属于另一个 PayPal 环境。");
  if (order.status === "refunded") return { ok: true, status: "refunded" };
  if (order.status === "refund_pending") return reconcileRefund(orderId);
  const renewal = order.order_kind === "renew_cloud";
  if (!reason.trim() || !(renewal ? canRequestRenewalRefund(order) : canStartRefund(order))) {
    return skipped("此订单不允许发起退款，请先核对处理状态。");
  }
  if (!getPaymentProvider(order) || !order.stripe_payment_intent_id || !order.amount_total || !order.currency) {
    return skipped("缺少可核对的支付信息，请人工检查。");
  }
  const db = createAdminClient();
  if (renewal ? !(await verifyRenewalRefundReceipt(order)) : await fulfillmentExists(order)) {
    return skipped("订单权益凭据不匹配或任务已开始，请人工核对。");
  }
  const { data, error } = await db.from("web_stripe_orders").update({
    status: "refund_pending", compensation_status: "refund_pending",
    refund_started_at: new Date().toISOString(), refund_reason: reason.trim().slice(0, 500),
    compensation_note: "Refund requested.", next_retry_at: null,
  }).eq("id", order.id).eq("updated_at", order.updated_at)
    .in("status", renewal ? ["processed", "failed", "manual_review_required"] : ["failed", "manual_review_required"])
    .is("refund_started_at", null).is("provider_refund_id", null)
    .is("stripe_refund_id", null).is("build_started_at", null)
    .is("refunded_at", null).is("payment_reversed_at", null)
    .select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return skipped("订单状态已变化，请刷新后重试。");
  await logRefund(order, "payment_refund_started", reason.trim().slice(0, 500));
  return reconcileRefund(orderId);
}

export async function reconcileRefund(orderId: string, options?: { confirmedNoRefund?: boolean }): Promise<RefundResult> {
  const order = await getOrderById(orderId);
  if (!order) return skipped("订单不存在。");
  if (order.status === "refunded") return { ok: true, status: "refunded" };
  if (order.status !== "refund_pending") return skipped("订单不在退款处理中。");
  const provider = getPaymentProvider(order);
  const paymentId = order.stripe_payment_intent_id;
  const refundId = order.provider_refund_id || order.stripe_refund_id;
  if (!provider || !paymentId) return skipped("无法识别支付平台，请人工核对。");
  const confirmed = options?.confirmedNoRefund === true && provider === "paypal" && order.order_kind === "renew_cloud";
  if (!refundId && (order.provider_refund_status === "review_required" || !canReplayRefund(order.refund_started_at)) && !confirmed) {
    return skipped("请先在支付平台核对退款，再由管理员确认处理。");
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
    if (!refundId && provider === "paypal" && order.order_kind === "renew_cloud") {
      stage = "verify_provider_capture";
      if (!order.stripe_session_id || !order.amount_total || !order.currency) {
        throw new RefundReviewRequired("PayPal payment evidence is missing.");
      }
      const capture = await verifyPayPalRenewalCapture({
        sessionId: order.stripe_session_id, orderId: order.id, captureId: paymentId,
        amountCents: order.amount_total, currency: order.currency,
      });
      if (capture.status !== "COMPLETED") throw new RefundReviewRequired("PayPal capture is not refundable automatically.");
      const { data: claimed, error: claimError } = await db.rpc("ndjc_claim_renew_refund_submit", {
        p_order_id: order.id, p_confirmed: confirmed,
      });
      if (claimError) throw new Error(claimError.message);
      if (!claimed) return skipped("退款正在核对，请稍后刷新。");
    }
    // Replays always use the original provider idempotency key.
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
    const needsReview = error instanceof RefundReviewRequired && order.order_kind === "renew_cloud";
    let failureUpdate = db.from("web_stripe_orders").update({
      compensation_note: needsReview
        ? "支付平台资源或交易信息需核对，请先在 PayPal 确认退款状态。"
        : "退款结果待核对，请查询支付平台状态。",
      ...(needsReview ? { provider_refund_status: "review_required" } : {}),
    }).eq("id", order.id).eq("status", "refund_pending");
    failureUpdate = refundId ? failureUpdate.eq("provider_refund_id", refundId) : failureUpdate.is("provider_refund_id", null);
    await failureUpdate;
    return { ok: false, status: "refund_pending", error: "退款结果待核对，请稍后查询状态。" };
  }
}


// Called only after an authenticated administrator supplies a refund ID or
// explicitly confirms that no refund exists in the PayPal dashboard.
export async function resolvePayPalRenewalRefund(orderId: string, refundId: string, confirmedNoRefund: boolean): Promise<RefundResult> {
  const order = await getOrderById(orderId);
  if (!order || order.status !== "refund_pending" || order.order_kind !== "renew_cloud" ||
      getPaymentProvider(order) !== "paypal" || !order.stripe_session_id ||
      !order.stripe_payment_intent_id || !order.amount_total || !order.currency ||
      order.provider_refund_id || order.stripe_refund_id) return skipped("订单状态已变化，请刷新。");
  if (!matchesRenewalEnvironment(order)) return skipped("该订单属于另一个 PayPal 环境。");
  if (Boolean(refundId) === confirmedNoRefund) return skipped("请选择已有退款编号或确认尚未退款。");
  try {
    const capture = await verifyPayPalRenewalCapture({ sessionId: order.stripe_session_id,
      orderId: order.id, captureId: order.stripe_payment_intent_id,
      amountCents: order.amount_total, currency: order.currency });
    if (refundId) {
      if (!/^[a-z0-9_-]{8,64}$/i.test(refundId)) return skipped("退款编号格式无效。");
      const refund = await readVerifiedPayPalRefund(refundId, order.stripe_payment_intent_id);
      if (!matchesFullRefund(order, refund)) return skipped("退款金额或币种不匹配。");
      const { data, error } = await createAdminClient().from("web_stripe_orders").update({
        provider_refund_id: refund.id, provider_refund_status: refund.status.toLowerCase(),
      }).eq("id", order.id).eq("status", "refund_pending").is("provider_refund_id", null)
        .is("stripe_refund_id", null).select("id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return skipped("订单状态已变化，请刷新。");
      return reconcileRefund(order.id);
    }
    if (capture.status !== "COMPLETED") return skipped("交易状态不允许重新申请退款，请核对已有退款。");
    return reconcileRefund(order.id, { confirmedNoRefund: true });
  } catch {
    return skipped("无法核验 PayPal 交易或退款，请核对账户、环境和交易编号。");
  }
}
