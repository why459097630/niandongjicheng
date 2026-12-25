"use client";

import { useCallback, useEffect, useState } from "react";
import { canReplayRefund, canStartRefund, getPaymentProvider, getRefundOutcome } from "@/lib/payments/orderSafety";
import { getOrderCategory, orderCategories, type AdminPaymentOrder, type OrderFilter } from "@/lib/payments/adminOrders";

const labels: Record<OrderFilter, string> = {
  all: "全部", unfulfilled: "已付款未续期", processing: "续期处理中", renewed: "续期成功", refund_pending: "退款处理中", refunded: "已退款",
};
const button = "rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50";
const emptyStats = { unfulfilled: 0, processing: 0, renewed: 0, refund_pending: 0, refunded: 0 };
type ListResponse = { ok?: boolean; items?: AdminPaymentOrder[]; total?: number; pageSize?: number; stats?: typeof emptyStats; error?: string };

function date(value: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}
function money(order: AdminPaymentOrder) {
  return order.amount_total === null || !order.currency ? "—" :
    (order.amount_total / 100).toFixed(2) + " " + order.currency.toUpperCase();
}
function statusText(order: AdminPaymentOrder) {
  if (order.order_kind === "renew_cloud" && order.status === "processed" &&
      order.fulfillment_state !== "applied") return "续期凭据待核对";
  if (getOrderCategory(order) === "unfulfilled" && order.fulfillment_state === "applied") return "已发放，待补写状态";
  if (order.status === "failed" && order.compensation_status === "pending_retry") return "等待自动重试";
  if (order.status === "paid") return "已付款，等待处理";
  if (order.status === "processing") return "正在处理";
  return labels[getOrderCategory(order)];
}

function OrderCard({ order, busy, onAction }: {
  order: AdminPaymentOrder; busy: boolean;
  onAction: (id: string, action: "retry" | "start" | "reconcile", reason?: string) => Promise<boolean>;
}) {
  const [refundOpen, setRefundOpen] = useState(false);
  const [reason, setReason] = useState("");
  const category = getOrderCategory(order);
  const provider = getPaymentProvider(order);
  const canRetry = category === "unfulfilled" && !order.refund_started_at && !order.provider_refund_id &&
    !order.stripe_refund_id && Boolean(order.paid_at);
  const needsFinalization = (order.order_kind === "renew_cloud" && (Boolean(order.renewal_applied_at) || order.fulfillment_state === "applied")) ||
    (order.order_kind === "generate_app" && Boolean(order.build_started_at));
  const canRefund = Boolean(provider && order.stripe_payment_intent_id &&
    ((canStartRefund(order) && (order.order_kind !== "renew_cloud" || order.fulfillment_state === "missing")) ||
      (order.order_kind === "renew_cloud" && order.status === "processed" && order.renewal_applied_at && order.reversal_eligible)));
  const canRetryOrder = canRetry && (order.order_kind !== "renew_cloud" || order.fulfillment_state === "missing" || order.fulfillment_state === "applied");
  const refundNeedsReview = category === "refund_pending" &&
    (order.provider_refund_status === "amount_mismatch" ||
      getRefundOutcome(order.provider_refund_status || "") === "failed" ||
      (!order.provider_refund_id && !order.stripe_refund_id && !canReplayRefund(order.refund_started_at)));
  return <article className="rounded-[24px] border border-slate-200/80 bg-white/85 p-4 md:p-5">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-base font-bold text-slate-950">{order.merchant_name || (order.order_kind === "renew_cloud" ? "云端续费" : "历史生成订单")}</h3>
      <span className="text-xs font-semibold text-slate-500">{order.checkout_source === "web" ? "Web" : order.checkout_source === "pwa" ? "PWA" : "来源未知"}</span>
      <span className={"rounded-full border px-3 py-1 text-xs font-semibold " +
        (category === "unfulfilled" ? "border-amber-200 bg-amber-50 text-amber-700" :
          category === "refunded" ? "border-emerald-200 bg-emerald-50 text-emerald-700" :
            "border-sky-200 bg-sky-50 text-sky-700")}>{statusText(order)}</span>
      <span className="text-xs font-semibold text-slate-500">付款已确认</span>
      <span className="text-xs font-semibold text-slate-500">{provider === "paypal" ? "PayPal" : provider === "stripe" ? "Stripe" : "平台待核对"}</span>
      <span className="ml-auto text-lg font-bold text-slate-950">{money(order)}</span>
    </div>
    <div className="mt-3 min-w-0 overflow-x-auto" role="region" aria-label="支付记录摘要" tabIndex={0}>
      <div className="grid min-w-[49rem] grid-cols-[minmax(11rem,1.4fr)_minmax(10rem,1fr)_minmax(5.5rem,0.65fr)_minmax(10rem,1fr)_minmax(10rem,1fr)] gap-2">
        {[["商户 ID", order.store_id || "—"], ["支付时间", date(order.paid_at)], ["套餐天数", order.renew_id || "—"],
          ["起算日期", order.renewal_start_at ? date(order.renewal_start_at) : "待确认"],
          ["到期日期", order.renewal_end_at ? date(order.renewal_end_at) : "待确认"]].map(([label, value]) =>
          <div key={label} className="min-w-0 rounded-2xl border border-slate-100 bg-slate-50/70 px-3 py-2">
            <div className="text-xs text-slate-500">{label}</div>
            <div className={"mt-1 text-sm font-semibold text-slate-800 " + (label === "商户 ID" ? "break-all" : "whitespace-nowrap")}>{value}</div>
          </div>)}
      </div>
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {canRetryOrder && <button className={primary} disabled={busy} onClick={() => void onAction(order.id, "retry")}>{needsFinalization ? "补写完成状态" : order.order_kind === "renew_cloud" ? "手动续期" : "重试处理"}</button>}
      {canRefund && <button className={button + " text-red-700"} disabled={busy} onClick={() => setRefundOpen(!refundOpen)}>申请退款</button>}
      {category === "refund_pending" && (order.provider_refund_id || order.stripe_refund_id || !refundNeedsReview) && <button className={button} disabled={busy} onClick={() => void onAction(order.id, "reconcile")}>
        {order.provider_refund_id || order.stripe_refund_id ? "查询退款状态" : "核对退款结果"}
      </button>}
      {refundNeedsReview && <p role="alert" className="text-sm font-medium text-amber-800">
        退款结果需要人工核对，请先在支付平台确认，勿重复退款。
      </p>}
    </div>
    {refundOpen && canRefund && <form className="mt-3 rounded-2xl border border-red-200 bg-red-50/60 p-3"
      onSubmit={async e => { e.preventDefault(); if (reason.trim() && await onAction(order.id, "start", reason)) { setRefundOpen(false); } }}>
      <p className="text-sm font-semibold text-red-800">确认退回 {money(order)}？退款操作无法撤销。</p>
      <label className="mt-2 block text-sm text-slate-700">退款原因
        <input className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2" value={reason}
          maxLength={500} required onChange={e => setReason(e.target.value)} />
      </label>
      <div className="mt-2 flex gap-2">
        <button type="submit" className="rounded-full bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !reason.trim()}>确认退款</button>
        <button type="button" className={button} onClick={() => setRefundOpen(false)}>取消</button>
      </div>
    </form>}
    <details className="mt-3 text-sm text-slate-600">
      <summary className="cursor-pointer font-semibold text-slate-700">查看订单详情</summary>
      <dl className="mt-2 grid gap-2 rounded-2xl bg-slate-50 p-3 sm:grid-cols-2">
        {[
          ["系统订单 ID", order.id], ["商户 ID", order.store_id], ["用户 ID", order.user_id],
          ["PayPal 订单 ID / 支付会话", order.stripe_session_id], ["PayPal 交易 ID / 支付流水", order.stripe_payment_intent_id],
          ["创建时间", date(order.created_at)], ["自动重试次数", String(order.retry_count || 0)],
          ["人工重试次数", String(order.manual_retry_count || 0)], ["下次重试", date(order.next_retry_at)],
          ["退款编号", order.provider_refund_id || order.stripe_refund_id], ["退款状态", order.provider_refund_status],
          ["退款时间", date(order.refunded_at)], ["退款原因", order.refund_reason],
          ["处理说明", order.compensation_note], ["错误信息", order.error],
        ].filter(([, value]) => value).map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="text-xs text-slate-500">{label}</dt><dd className="break-all font-medium">{value}
            {Boolean(label?.includes("ID")) && <button type="button" className="ml-2 text-xs text-violet-700 underline"
              onClick={() => { void navigator.clipboard.writeText(String(value)).catch(() => {}); }}>复制</button>}</dd>
        </div>)}
      </dl>
    </details>
  </article>;
}

export default function AdminOrdersPanel() {
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [page, setPage] = useState(1);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<ListResponse>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(n => n + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setListError("");
    const params = new URLSearchParams({ status: filter, page: String(page), q: search, source, from, to });
    void fetch("/api/admin/orders?" + params, { cache: "no-store", signal: controller.signal })
      .then(async res => {
        const body = await res.json() as ListResponse;
        if (!res.ok || !body.ok) throw new Error(body.error || "订单加载失败。");
        if (!controller.signal.aborted) setData(body);
      }).catch(e => {
        if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : "订单加载失败。");
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filter, page, search, source, from, to, refresh]);

  async function action(id: string, kind: "retry" | "start" | "reconcile", reason?: string) {
    setBusy(id); setMessage(""); setError("");
    try {
      const response = await fetch(kind === "retry" ? "/api/admin/orders/retry" : "/api/admin/orders/refund", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: id, action: kind, reason }),
      });
      const body = await response.json();
      if (!response.ok || !body.ok || body.status === "skipped") {
        throw new Error(body.error || "操作未执行，请刷新并核对订单状态。");
      }
      setMessage(body.status === "refunded" ? "退款已完成。" : body.status === "refund_pending" ? "退款处理中，请稍后查询。" :
        body.status === "processed" ? "订单处理完成。" : "操作已提交，请查看最新状态。");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败。");
      return false;
    }
    finally { setBusy(""); reload(); }
  }

  const stats = data.stats || emptyStats;
  const pages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 20)));
  return <section className="space-y-4">
    <header className="rounded-[24px] border border-white/70 bg-white/80 p-4 md:p-5">
      <h2 className="text-xl font-bold text-slate-950">支付处理</h2>
      <p className="mt-1 text-sm text-slate-500">查看 Web 与 PWA 的付款、云端续期和退款记录。</p>
    </header>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
      {orderCategories.map(category => <button key={category} onClick={() => { setFilter(category); setPage(1); }}
        className={"rounded-[20px] border p-3 text-left transition " + (filter === category ? "border-violet-300 bg-violet-50" : "border-white/80 bg-white/80")}>
        <span className="text-xs font-semibold text-slate-500">{labels[category]}</span>
        <span className="mt-1 block text-2xl font-bold text-slate-950">{data.stats ? stats[category] : "—"}</span>
      </button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {(["all", ...orderCategories] as OrderFilter[]).map(item => <button key={item} aria-pressed={filter === item}
        className={filter === item ? primary : button} onClick={() => { setFilter(item); setPage(1); }}>{labels[item]}</button>)}
      <button className={button} onClick={reload}>刷新</button>
    </div>
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); setSearch(input.trim()); setPage(1); }}>
      <input aria-label="订单、用户或商家 ID" placeholder="输入系统、商户、用户或 PayPal ID" value={input}
        onChange={e => setInput(e.target.value)} className="min-w-0 flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm" />
      <button className={button}>搜索</button>
      {search && <button type="button" className={button} onClick={() => { setInput(""); setSearch(""); setPage(1); }}>清除</button>}
    </form>
    <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white/80 p-3 text-sm text-slate-700">
      <label>来源 <select className="rounded-xl border border-slate-200 p-2" value={source}
        onChange={e => { setSource(e.target.value); setPage(1); }}>
        <option value="all">全部</option><option value="web">Web</option><option value="pwa">PWA</option><option value="unknown">未知</option>
      </select></label>
      <label>支付日期从 <input type="date" className="rounded-xl border border-slate-200 p-2" value={from}
        onChange={e => { setFrom(e.target.value); setPage(1); }} /></label>
      <label>至 <input type="date" className="rounded-xl border border-slate-200 p-2" value={to}
        onChange={e => { setTo(e.target.value); setPage(1); }} /></label>
      <span className="text-xs text-slate-500">北京时间</span>
    </div>
    {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {listError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{listError}</p>}
    {loading && <p role="status" className="text-sm text-slate-500">正在加载订单…</p>}
    {!loading && !data.items?.length && !error && !listError && <p className="rounded-2xl bg-white/80 p-5 text-sm text-slate-500">当前筛选下暂无记录。</p>}
    {data.items?.map(order => <OrderCard key={order.id} order={order} busy={Boolean(busy)} onAction={action} />)}
    {pages > 1 && <div className="flex items-center justify-end gap-2">
      <button className={button} disabled={page <= 1} onClick={() => setPage(p => p - 1)}>上一页</button>
      <span className="text-sm text-slate-600">{page} / {pages}</span>
      <button className={button} disabled={page >= pages} onClick={() => setPage(p => p + 1)}>下一页</button>
    </div>}
  </section>;
}
