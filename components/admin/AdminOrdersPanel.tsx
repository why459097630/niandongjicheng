"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
type AdminOrderItem = {
  id: string;
  order_kind: "generate_app" | "renew_cloud";
  user_id: string;
  run_id: string | null;
  store_id: string | null;
  renew_id: string | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  status:
    | "created"
    | "checkout_created"
    | "paid"
    | "processing"
    | "processed"
    | "failed"
    | "manual_review_required"
    | "refund_pending"
    | "refunded"
    | "canceled";
  amount_total: number | null;
  currency: string | null;
  paid_at: string | null;
  failed_at: string | null;
  processed_at: string | null;
  retry_count: number | null;
  manual_retry_count: number | null;
  next_retry_at: string | null;
  compensation_status:
    | "none"
    | "pending_retry"
    | "retrying"
    | "manual_review_required"
    | "refund_pending"
    | "refunded"
    | null;
  compensation_note: string | null;
  last_retry_at: string | null;
  admin_notified_at: string | null;
  manual_review_required_at: string | null;
  refunded_at: string | null;
  refund_reason: string | null;
  stripe_refund_id: string | null;
  renewal_applied_at: string | null;
  build_started_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

type AdminOrdersResponse = {
  ok: boolean;
  items?: AdminOrderItem[];
  error?: string;
};

function formatDateTime(value?: string | null) {
  if (!value) return "-";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatMoney(value?: number | null, currency?: string | null) {
  if (typeof value !== "number") {
    return "-";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: (currency || "USD").toUpperCase(),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value / 100);
}

function formatOrderKind(kind: AdminOrderItem["order_kind"]) {
  return kind === "generate_app" ? "付费构建" : "云端续费";
}

function getSecondaryIdMeta(order: AdminOrderItem) {
  if (order.order_kind === "generate_app") {
    return {
      label: "RUN ID",
      value: order.run_id || "-",
    };
  }

  return {
    label: "RENEW ID",
    value: order.renew_id || "-",
  };
}

function getOrderStatusMeta(order: AdminOrderItem) {
  if (order.status === "refunded") {
    return {
      label: "已退款",
      className: "border-red-200 bg-red-50 text-red-600",
    };
  }

  if (order.status === "refund_pending") {
    return {
      label: "退款处理中",
      className: "border-rose-200 bg-rose-50 text-rose-600",
    };
  }

  if (
    order.status === "manual_review_required" ||
    order.compensation_status === "manual_review_required"
  ) {
    return {
      label: "人工处理中",
      className: "border-amber-200 bg-amber-50 text-amber-700",
    };
  }

  if (
    order.compensation_status === "pending_retry" ||
    order.compensation_status === "retrying"
  ) {
    return {
      label: "自动补偿中",
      className: "border-violet-200 bg-violet-50 text-violet-700",
    };
  }

  if (order.status === "failed") {
    return {
      label: "失败待处理",
      className: "border-red-200 bg-red-50 text-red-600",
    };
  }

  if (order.status === "processed") {
    return {
      label: "已完成",
      className: "border-emerald-200 bg-emerald-50 text-emerald-600",
    };
  }

  return {
    label: order.status,
    className: "border-slate-200 bg-slate-50 text-slate-600",
  };
}

function getOrderActionSummary(order: AdminOrderItem) {
  if (order.status === "refunded") {
    return {
      title: "订单已结束",
      description: "当前无需进一步操作。",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (order.status === "refund_pending") {
    return {
      title: "等待退款结果",
      description: "建议先确认 Stripe 退款状态，再决定是否继续操作。",
      className: "border-rose-200 bg-rose-50 text-rose-700",
    };
  }

  if (
    order.status === "manual_review_required" ||
    order.compensation_status === "manual_review_required"
  ) {
    return {
      title: "需要人工处理",
      description: "自动补偿已停止，请人工确认后执行 Retry 或 Refund。",
      className: "border-amber-200 bg-amber-50 text-amber-800",
    };
  }

  if (
    order.compensation_status === "pending_retry" ||
    order.compensation_status === "retrying"
  ) {
    return {
      title: "等待自动补偿",
      description: "系统仍在自动重试，当前优先等待下一次补偿结果。",
      className: "border-violet-200 bg-violet-50 text-violet-700",
    };
  }

  if (order.status === "failed") {
    return {
      title: "待人工确认",
      description: "请先查看失败原因，再决定 Retry 或 Refund。",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (order.status === "processed") {
    return {
      title: "订单已完成",
      description: "当前已处理成功，无需人工介入。",
      className: "border-emerald-200 bg-emerald-50 text-emerald-700",
    };
  }

  return {
    title: "状态待确认",
    description: "请结合当前状态与错误信息决定下一步操作。",
    className: "border-slate-200 bg-slate-50 text-slate-700",
  };
}

function shouldShowCompensationNote(order: AdminOrderItem) {
  const note = order.compensation_note?.trim();

  if (!note) {
    return false;
  }

  const normalized = note.toLowerCase();

  if (
    normalized === "refund completed." ||
    normalized === "refund completed" ||
    normalized === "refunded." ||
    normalized === "refunded"
  ) {
    return false;
  }

  return true;
}

function getProgressRows(order: AdminOrderItem) {
  return [
    { label: "失败时间", value: formatDateTime(order.failed_at) },
    { label: "自动重试", value: `${String(order.retry_count || 0)} 次` },
    { label: "人工重试", value: `${String(order.manual_retry_count || 0)} 次` },
    { label: "最近重试", value: formatDateTime(order.last_retry_at) },
    { label: "下次补偿", value: formatDateTime(order.next_retry_at) },
    { label: "管理员通知", value: formatDateTime(order.admin_notified_at) },
  ];
}

function getMetricHintItems(hint?: string) {
  if (!hint) {
    return [];
  }

  return hint
    .split("/")
    .map((item) => item.trim())
    .filter(Boolean);
}

function MetricCard({
  title,
  value,
  hint,
}: {
  title: string;
  value: string;
  hint?: string;
}) {
  const hintItems = getMetricHintItems(hint);
  const showSideHint = hintItems.length > 1;

  return (
    <div className="rounded-3xl border border-white/60 bg-white/80 p-5 shadow-[0_18px_50px_rgba(15,23,42,0.06)] backdrop-blur-xl">
      <div className="flex min-h-[92px] items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold uppercase tracking-[0.18em] text-slate-400">{title}</div>
          <div className="mt-3 text-3xl font-bold tracking-[-0.04em] text-slate-900">{value}</div>
        </div>

        {showSideHint ? (
          <div className="shrink-0 rounded-2xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-right">
            <div className="space-y-1">
              {hintItems.map((item) => (
                <div key={item} className="whitespace-nowrap text-xs font-medium text-slate-500">
                  {item}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {hint && !showSideHint ? <div className="mt-2 text-sm text-slate-500">{hint}</div> : null}
    </div>
  );
}

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[28px] border border-white/70 bg-white/82 p-5 shadow-[0_18px_50px_rgba(15,23,42,0.06)] backdrop-blur-xl md:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold tracking-[-0.03em] text-slate-900">{title}</h3>
          {description ? <p className="mt-1 text-sm text-slate-500">{description}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600">
      {children}
    </span>
  );
}


export default function AdminOrdersPanel() {
  const [adminOrders, setAdminOrders] = useState<AdminOrderItem[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [actioningOrderId, setActioningOrderId] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionsKindFilter, setActionsKindFilter] = useState<"all" | "generate_app" | "renew_cloud">("all");
  const [actionsStatusFilter, setActionsStatusFilter] = useState<
    "all" | "auto_retry" | "manual_review" | "refund_pending" | "refunded" | "failed"
  >("all");
  const [actionsPage, setActionsPage] = useState(1);
  const actionsPageSize = 10;
  const refreshAdminOrdersOnly = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError(null);
    try {
      const response = await fetch("/api/admin/orders", { cache: "no-store" });
      const json = await response.json() as AdminOrdersResponse;
      if (!response.ok || !json.ok) throw new Error(json.error || "订单加载失败。");
      setAdminOrders(json.items || []);
    } catch (error) {
      setOrdersError(error instanceof Error ? error.message : "订单加载失败。");
    } finally { setOrdersLoading(false); }
  }, []);
  useEffect(() => { void refreshAdminOrdersOnly(); }, [refreshAdminOrdersOnly]);
  const autoRetryOrders = adminOrders.filter(order =>
    order.compensation_status === "pending_retry" || order.compensation_status === "retrying");
  const manualReviewOrders = adminOrders.filter(order =>
    order.status === "manual_review_required" || order.compensation_status === "manual_review_required");
  const refundPendingOrders = adminOrders.filter(order => order.status === "refund_pending");
  const refundedOrders = adminOrders.filter(order => order.status === "refunded");
  const actionableOrders = useMemo(
    () =>
      adminOrders.filter((order) =>
        ["failed", "manual_review_required", "refund_pending", "refunded"].includes(order.status),
      ),
    [adminOrders],
  );

  const filteredActionableOrders = useMemo(() => {
    return actionableOrders.filter((order) => {
      const kindMatched =
        actionsKindFilter === "all" ? true : order.order_kind === actionsKindFilter;

      const statusMatched =
        actionsStatusFilter === "all"
          ? true
          : actionsStatusFilter === "auto_retry"
            ? order.compensation_status === "pending_retry" || order.compensation_status === "retrying"
            : actionsStatusFilter === "manual_review"
              ? order.status === "manual_review_required" || order.compensation_status === "manual_review_required"
              : actionsStatusFilter === "refund_pending"
                ? order.status === "refund_pending"
                : actionsStatusFilter === "refunded"
                  ? order.status === "refunded"
                  : actionsStatusFilter === "failed"
                    ? order.status === "failed"
                    : true;

      return kindMatched && statusMatched;
    });
  }, [actionableOrders, actionsKindFilter, actionsStatusFilter]);

  const actionsTotalPages = Math.max(1, Math.ceil(filteredActionableOrders.length / actionsPageSize));
  const safeActionsPage = Math.min(actionsPage, actionsTotalPages);
  const actionsStartIndex = (safeActionsPage - 1) * actionsPageSize;
  const pagedActionableOrders = filteredActionableOrders.slice(
    actionsStartIndex,
    actionsStartIndex + actionsPageSize,
  );

  useEffect(() => {
    setActionsPage(1);
  }, [actionsKindFilter, actionsStatusFilter]);

  useEffect(() => {
    if (actionsPage > actionsTotalPages) {
      setActionsPage(actionsTotalPages);
    }
  }, [actionsPage, actionsTotalPages]);

  async function handleRetry(orderId: string) {
    try {
      setActioningOrderId(orderId);
      setActionError("");
      setActionMessage("");

      const response = await fetch("/api/admin/orders/retry", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ orderId }),
      });

      const json = await response.json();

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to retry order.");
      }

      setActionMessage(`订单 ${orderId} 已触发手动重试。`);
      await refreshAdminOrdersOnly();
    } catch (retryError) {
      setActionError(retryError instanceof Error ? retryError.message : "Failed to retry order.");
    } finally {
      setActioningOrderId("");
    }
  }

  async function handleRefund(orderId: string) {
    const reason = window.prompt("请输入退款原因。", "Manual refund after compensation failed.") || "";

    if (!reason.trim()) {
      return;
    }

    try {
      setActioningOrderId(orderId);
      setActionError("");
      setActionMessage("");

      const response = await fetch("/api/admin/orders/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orderId,
          reason: reason.trim(),
        }),
      });

      const json = await response.json();

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to refund order.");
      }

      setActionMessage(`订单 ${orderId} 已提交 Stripe 退款。`);
      await refreshAdminOrdersOnly();
    } catch (refundError) {
      setActionError(refundError instanceof Error ? refundError.message : "Failed to refund order.");
    } finally {
      setActioningOrderId("");
    }
  }


  return <div className="space-y-4">
    {actionMessage && <p role="status" className="rounded-2xl bg-emerald-50 p-3 text-sm text-emerald-700">{actionMessage}</p>}
    {actionError && <p role="alert" className="rounded-2xl bg-rose-50 p-3 text-sm text-rose-700">{actionError}</p>}

              <SectionCard
                title="支付订单人工处理面板"
                description="这里接的是真实 web_stripe_orders。自动补偿中、人工处理中、待退款、已退款都会出现在这里。"
              >
                <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <MetricCard title="自动补偿中" value={String(autoRetryOrders.length)} hint="pending_retry / retrying" />
                  <MetricCard title="人工处理中" value={String(manualReviewOrders.length)} hint="manual_review_required" />
                  <MetricCard title="退款处理中" value={String(refundPendingOrders.length)} hint="refund_pending" />
                  <MetricCard title="已退款" value={String(refundedOrders.length)} hint="refunded" />
                </div>

                <div className="mb-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      void refreshAdminOrdersOnly();
                    }}
                    className="inline-flex h-[40px] items-center justify-center rounded-full border border-slate-200 bg-white px-5 text-sm font-semibold text-slate-700 shadow-[0_6px_14px_rgba(15,23,42,0.05)] transition hover:bg-slate-50"
                  >
                    刷新异常订单
                  </button>

                  <select
                    value={actionsKindFilter}
                    onChange={(e) => setActionsKindFilter(e.target.value as "all" | "generate_app" | "renew_cloud")}
                    className="h-[40px] rounded-full border border-slate-200 bg-white px-4 text-sm text-slate-700 shadow-[0_6px_14px_rgba(15,23,42,0.05)]"
                  >
                    <option value="all">全部类型</option>
                    <option value="generate_app">只看付费构建</option>
                    <option value="renew_cloud">只看云端续费</option>
                  </select>

                  <select
                    value={actionsStatusFilter}
                    onChange={(e) =>
                      setActionsStatusFilter(
                        e.target.value as "all" | "auto_retry" | "manual_review" | "refund_pending" | "refunded" | "failed",
                      )
                    }
                    className="h-[40px] rounded-full border border-slate-200 bg-white px-4 text-sm text-slate-700 shadow-[0_6px_14px_rgba(15,23,42,0.05)]"
                  >
                    <option value="all">全部状态</option>
                    <option value="auto_retry">自动补偿中</option>
                    <option value="manual_review">人工处理中</option>
                    <option value="refund_pending">退款处理中</option>
                    <option value="refunded">已退款</option>
                    <option value="failed">失败待处理</option>
                  </select>

                  {ordersLoading ? (
                    <span className="text-sm text-slate-500">正在刷新订单...</span>
                  ) : null}

                  {ordersError ? (
                    <span className="text-sm text-rose-600">{ordersError}</span>
                  ) : null}
                </div>

                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-600">
                  <span>
                    当前筛选后共 {filteredActionableOrders.length} 条，显示第 {filteredActionableOrders.length === 0 ? 0 : actionsStartIndex + 1}
                    -{Math.min(actionsStartIndex + actionsPageSize, filteredActionableOrders.length)} 条
                  </span>
                  <span>
                    第 {safeActionsPage} / {actionsTotalPages} 页
                  </span>
                </div>

                <div className="space-y-4">
{pagedActionableOrders.length > 0 ? (
  pagedActionableOrders.map((order) => {
    const statusMeta = getOrderStatusMeta(order);
    const secondaryIdMeta = getSecondaryIdMeta(order);
    const actionSummary = getOrderActionSummary(order);
    const progressRows = getProgressRows(order);
    const showCompensationNote = shouldShowCompensationNote(order);
    const canRetry =
      order.status === "failed" || order.status === "manual_review_required";
    const canRefund =
      order.status === "failed" ||
      order.status === "manual_review_required" ||
      order.status === "refund_pending";

    return (
      <div
        key={order.id}
        className="rounded-[26px] border border-slate-200/80 bg-white/90 p-4 shadow-[0_10px_24px_rgba(15,23,42,0.05)]"
      >
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-[15px] font-bold text-slate-900">{formatOrderKind(order.order_kind)}</div>
              <span className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${statusMeta.className}`}>
                {statusMeta.label}
              </span>
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600">
                订单 ID · {order.id}
              </span>
            </div>

            <div className="mt-3 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 px-4 py-2.5">
                <div className="text-[11px] uppercase tracking-[0.12em] text-slate-400">金额</div>
                <div className="mt-1.5 text-sm font-semibold text-slate-900">
                  {formatMoney(order.amount_total, order.currency)}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 px-4 py-2.5">
                <div className="text-[11px] uppercase tracking-[0.12em] text-slate-400">
                  {secondaryIdMeta.label}
                </div>
                <div className="mt-1.5 break-all text-sm font-semibold text-slate-900">
                  {secondaryIdMeta.value}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 px-4 py-2.5">
                <div className="text-[11px] uppercase tracking-[0.12em] text-slate-400">STORE ID</div>
                <div className="mt-1.5 break-all text-sm font-semibold text-slate-900">
                  {order.store_id || "-"}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 px-4 py-2.5">
                <div className="text-[11px] uppercase tracking-[0.12em] text-slate-400">支付时间</div>
                <div className="mt-1.5 text-sm font-semibold text-slate-900">
                  {formatDateTime(order.paid_at)}
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <Pill>用户 {order.user_id}</Pill>
            </div>

            <div className="mt-3 grid items-start gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(280px,0.75fr)]">
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                <div className="text-sm font-semibold text-slate-900">处理进度</div>
                <div className="mt-2.5 grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                  {progressRows.map((item) => (
                    <div key={`${order.id}-${item.label}`} className="min-w-0">
                      <div className="text-[11px] uppercase tracking-[0.12em] text-slate-400">
                        {item.label}
                      </div>
                      <div className="mt-1 break-all text-sm font-medium text-slate-700">
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className={`rounded-2xl border px-4 py-3 ${actionSummary.className}`}>
                <div className="text-sm font-semibold">{actionSummary.title}</div>
                <div className="mt-1.5 text-sm leading-6">{actionSummary.description}</div>
              </div>
            </div>

            {order.error || order.refund_reason || showCompensationNote ? (
              <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                  说明
                </div>

                {order.error ? (
                  <div className="mt-2">
                    <div className="text-xs font-semibold text-rose-500">失败原因 / 错误码</div>
                    <div className="mt-1 break-all text-sm text-rose-700">{order.error}</div>
                  </div>
                ) : null}

                {order.refund_reason ? (
                  <div className={order.error ? "mt-3" : "mt-2"}>
                    <div className="text-xs font-semibold text-red-500">退款备注</div>
                    <div className="mt-1 text-sm text-red-700">{order.refund_reason}</div>
                  </div>
                ) : null}

                {showCompensationNote ? (
                  <div className={order.error || order.refund_reason ? "mt-3" : "mt-2"}>
                    <div className="text-xs font-semibold text-violet-500">补偿说明</div>
                    <div className="mt-1 text-sm text-violet-700">{order.compensation_note}</div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-3 xl:w-[200px] xl:flex-col">
            <button
              type="button"
              disabled={!canRetry || actioningOrderId === order.id}
              onClick={() => {
                void handleRetry(order.id);
              }}
              className={`inline-flex h-[40px] w-[170px] items-center justify-center rounded-full px-5 text-sm font-semibold transition ${
                canRetry
                  ? "border border-sky-200 bg-gradient-to-r from-sky-100 to-sky-50 text-sky-700 shadow-[0_8px_18px_rgba(14,165,233,0.10)] hover:-translate-y-0.5 hover:shadow-[0_12px_22px_rgba(14,165,233,0.14)]"
                  : "border border-slate-200 bg-slate-100 text-slate-400"
              }`}
            >
              {actioningOrderId === order.id ? "处理中..." : "Retry"}
            </button>

            <button
              type="button"
              disabled={!canRefund || actioningOrderId === order.id}
              onClick={() => {
                void handleRefund(order.id);
              }}
              className={`inline-flex h-[40px] w-[170px] items-center justify-center rounded-full px-5 text-sm font-semibold transition ${
                canRefund
                  ? "border border-red-200 bg-red-50 text-red-600 shadow-[0_6px_14px_rgba(239,68,68,0.06)] hover:bg-red-100"
                  : "border border-slate-200 bg-slate-100 text-slate-400"
              }`}
            >
              {actioningOrderId === order.id ? "处理中..." : "Refund"}
            </button>
          </div>
        </div>
      </div>
    );
  })
) : (
  <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
    当前筛选条件下没有需要人工处理的支付异常订单。
  </div>
)}
                </div>

                {filteredActionableOrders.length > actionsPageSize ? (
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setActionsPage((prev) => Math.max(1, prev - 1))}
                      disabled={safeActionsPage === 1}
                      className={`inline-flex h-[36px] items-center justify-center rounded-full px-4 text-sm font-semibold transition ${
                        safeActionsPage === 1
                          ? "border border-slate-200 bg-slate-100 text-slate-400"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      上一页
                    </button>

                    <span className="min-w-[72px] text-center text-sm text-slate-600">
                      {safeActionsPage} / {actionsTotalPages}
                    </span>

                    <button
                      type="button"
                      onClick={() => setActionsPage((prev) => Math.min(actionsTotalPages, prev + 1))}
                      disabled={safeActionsPage === actionsTotalPages}
                      className={`inline-flex h-[36px] items-center justify-center rounded-full px-4 text-sm font-semibold transition ${
                        safeActionsPage === actionsTotalPages
                          ? "border border-slate-200 bg-slate-100 text-slate-400"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      下一页
                    </button>
                  </div>
                ) : null}
              </SectionCard>
            
  </div>;
}
