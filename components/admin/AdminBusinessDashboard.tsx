"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { BusinessDashboard, BusinessPeriod, CloudState } from "@/lib/admin/businessTypes";

const periods: { id: BusinessPeriod; label: string }[] = [
  { id: "today", label: "今天" }, { id: "7d", label: "最近 7 天" },
  { id: "30d", label: "最近 30 天" }, { id: "all", label: "全部" },
];
const states: { id: CloudState; label: string; style: string }[] = [
  { id: "trial", label: "试用中", style: "bg-sky-50 text-sky-700 border-sky-200" },
  { id: "active", label: "正常付费", style: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  { id: "expired", label: "已过期", style: "bg-amber-50 text-amber-700 border-amber-200" },
  { id: "deleted", label: "已删除", style: "bg-slate-100 text-slate-600 border-slate-200" },
  { id: "unknown", label: "状态未知", style: "bg-slate-50 text-slate-600 border-slate-200" },
];
const card = "rounded-[26px] border border-white/70 bg-white/80 shadow-[0_14px_42px_rgba(15,23,42,0.06)] backdrop-blur-xl";
const number = new Intl.NumberFormat("zh-CN");

function date(value: string | null) {
  if (!value || Number.isNaN(new Date(value).getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
}
function money(values: Record<string, number>) {
  const entries = Object.entries(values);
  if (!entries.length) return "$0.00";
  return entries.map(([currency, cents]) => {
    try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100); }
    catch { return currency + " " + (cents / 100).toFixed(2); }
  }).join(" · ");
}
function rate(a: number, b: number) {
  return b ? ((a / b) * 100).toFixed(1) + "%" : "—";
}
function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className={card + " min-w-0 p-4 md:p-5"}>
    <div className="text-sm font-medium text-slate-500">{label}</div>
    <div className="mt-2 break-words text-2xl font-bold tracking-[-0.04em] text-slate-950 md:text-3xl">{value}</div>
    {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
  </div>;
}

export default function AdminBusinessDashboard({ onOpenChat }: { onOpenChat: () => void }) {
  const [data, setData] = useState<BusinessDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [period, setPeriod] = useState<BusinessPeriod>("today");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CloudState | "all" | "expiring">("all");
  const [sort, setSort] = useState<"created" | "expires">("created");
  const [page, setPage] = useState(1);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/business", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "统计加载失败。");
      setData(json as BusinessDashboard);
    } catch (err) {
      setError(err instanceof Error ? err.message : "统计加载失败。");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.merchants || []).filter(row =>
      (!q || [row.name, row.storeId, row.email || ""].some(v => v.toLowerCase().includes(q))) &&
      (filter === "all" || (filter === "expiring" ? row.expiring : row.status === filter)),
    ).sort((a, b) => sort === "created"
      ? b.createdAt.localeCompare(a.createdAt)
      : (a.expiresAt || "9999").localeCompare(b.expiresAt || "9999"));
  }, [data, search, filter, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  const currentPage = Math.min(page, pages);
  const summary = data?.periods[period];
  function showState(state: CloudState | "expiring") {
    setFilter(state); setPage(1);
    document.getElementById("merchant-records")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  return <div className="space-y-7">
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-[-0.04em]">运营总览</h2>
          <p className="mt-1 text-sm text-slate-500">按北京时间统计，最近 7 天和 30 天包含今天。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-full border border-white/80 bg-white/80 p-1">
            {periods.map(item => <button key={item.id} type="button" onClick={() => setPeriod(item.id)}
              aria-pressed={period === item.id}
              className={"rounded-full px-3 py-2 text-sm font-semibold transition " +
                (period === item.id ? "bg-slate-950 text-white" : "text-slate-600 hover:bg-slate-100")}>{item.label}</button>)}
          </div>
          <button type="button" onClick={() => void refresh()} disabled={loading}
            className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
            {loading ? "加载中…" : "刷新"}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="mb-3 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {summary ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Stat label="网站访客" value={number.format(summary.visitorSessions)} hint="按浏览器会话去重" />
        <Stat label="页面浏览量" value={number.format(summary.pageViews)} />
        <Stat label="新增商家" value={number.format(summary.newMerchants)} hint="新增注册账号" />
        <Stat label="成功生成" value={number.format(summary.generatedHubs)} hint="客户入口数" />
        <Stat label="续费订单" value={number.format(summary.renewalOrders)} hint="已完成" />
        <Stat label="续费收入" value={money(summary.revenue)} hint="已完成订单金额" />
      </div> : loading ? <div className={card + " p-6 text-sm text-slate-500"}>正在加载统计数据…</div> : null}
    </section>
    {data && <>
      <section>
        <h2 className="mb-3 text-xl font-bold tracking-[-0.03em]">云服务状态</h2>
        {!data.cloudAvailable && <p role="status" className="mb-3 text-sm text-amber-700">云端状态暂时无法读取，请稍后刷新。</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {states.filter(s => s.id !== "unknown" || data.cloud.unknown > 0).map(s =>
            <button type="button" key={s.id} onClick={() => showState(s.id)} className={card + " p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md"}>
              <span className={"inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold " + s.style}>{s.label}</span>
              <div className="mt-2 text-2xl font-bold text-slate-950">{data.cloudAvailable ? number.format(data.cloud[s.id]) : "—"}</div>
            </button>)}
          <button type="button" onClick={() => showState("expiring")} className={card + " p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md"}>
            <span className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">即将到期</span>
            <div className="mt-2 text-2xl font-bold text-slate-950">{data.cloudAvailable ? number.format(data.cloud.expiring) : "—"}</div>
            <div className="text-xs text-slate-500">3 天内，包含在试用或付费中</div>
          </button>
        </div>
      </section>
      {summary && <section className="grid gap-4 lg:grid-cols-2">
        <div className={card + " p-5 md:p-6"}>
          <h2 className="text-xl font-bold tracking-[-0.03em]">网站获客漏斗</h2>
          <p className="mt-1 text-xs text-slate-500">同一登录账号在所选期间按顺序去重。</p>
          <div className="mt-4 space-y-3">
            {["登录访客", "打开 Builder", "开始生成", "成功生成"].map((label, index) =>
              <div key={label}>
                <div className="mb-1 flex justify-between gap-2 text-sm">
                  <span className="font-medium text-slate-700">{label}</span>
                  <span className="text-slate-500">{number.format(summary.acquisition[index])} · {rate(summary.acquisition[index], summary.acquisition[0])}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-sky-400"
                    style={{ width: (summary.acquisition[0] ? summary.acquisition[index] / summary.acquisition[0] * 100 : 0) + "%" }} />
                </div>
              </div>)}
          </div>
        </div>
        <div className={card + " p-5 md:p-6"}>
          <h2 className="text-xl font-bold tracking-[-0.03em]">试用转付费</h2>
          <p className="mt-1 text-xs text-slate-500">按首次成功生成时间分组，统计这些账号至今的首次续费。</p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-slate-50 p-4"><div className="text-sm text-slate-500">试用商家</div><div className="mt-2 text-2xl font-bold">{number.format(summary.trialMerchants)}</div></div>
            <div className="rounded-2xl bg-slate-50 p-4"><div className="text-sm text-slate-500">首次续费</div><div className="mt-2 text-2xl font-bold">{number.format(summary.firstRenewedMerchants)}</div></div>
          </div>
          <div className="mt-4 rounded-2xl border border-violet-100 bg-violet-50/70 p-4 text-violet-700">
            <span className="text-sm font-medium">转付费率</span>
            <div className="mt-1 text-3xl font-bold">{rate(summary.firstRenewedMerchants, summary.trialMerchants)}</div>
          </div>
        </div>
      </section>}
      <section className={card + " flex flex-wrap items-center justify-between gap-3 p-5"}>
        <div><h2 className="text-xl font-bold">客服聊天</h2><p className="mt-1 text-sm text-slate-500">
          {data.support ? "未读消息 " + data.support.unread + " · 待回复会话 " + data.support.awaitingReply : "客服统计暂不可用"}
        </p></div>
        <button type="button" onClick={onOpenChat} className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white">进入客服聊天</button>
      </section>
      <section id="merchant-records" className={card + " scroll-mt-24 p-5 md:p-6"}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-xl font-bold tracking-[-0.03em]">商家记录</h2><p className="mt-1 text-sm text-slate-500">每个客户入口一条记录，共 {number.format(rows.length)} 条。</p></div>
          <div className="flex flex-wrap gap-2">
            <input aria-label="搜索商家" placeholder="搜索名称、邮箱或商户 ID" value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
              className="min-w-0 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm" />
            <select aria-label="云端状态" value={filter} onChange={e => { setFilter(e.target.value as typeof filter); setPage(1); }}
              className="rounded-full border border-slate-200 bg-white px-3 py-2 text-sm">
              <option value="all">全部状态</option><option value="expiring">即将到期</option>
              {states.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <select aria-label="排序" value={sort} onChange={e => { setSort(e.target.value as typeof sort); setPage(1); }}
              className="rounded-full border border-slate-200 bg-white px-3 py-2 text-sm">
              <option value="created">最近创建</option><option value="expires">到期时间</option>
            </select>
          </div>
        </div>
        <div className="mt-4 space-y-3">
          {rows.slice((currentPage - 1) * 10, currentPage * 10).map(row => {
            const state = states.find(s => s.id === row.status)!;
            return <article key={row.storeId} className="rounded-[22px] border border-slate-200/80 bg-slate-50/65 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="break-all text-lg font-bold text-slate-950">{row.name}</h3>
                <span className={"rounded-full border px-2.5 py-1 text-xs font-semibold " + state.style}>{state.label}</span>
                {row.expiring && <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">即将到期</span>}
              </div>
              <p className="mt-1 break-all text-sm text-slate-500">{row.storeId} · {row.email || "邮箱未知"}</p>
              <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
                {[
                  ["生成时间", date(row.createdAt)], ["云到期时间", date(row.expiresAt)],
                  ["计划删库时间", date(row.deleteAt)], ["续费次数", number.format(row.renewals)],
                  ["累计续费", money(row.revenue)],
                ].map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200/70 bg-white/80 px-3 py-2">
                  <div className="text-xs text-slate-500">{label}</div>
                  <div className="mt-1 break-words text-sm font-semibold text-slate-800">{value}</div>
                </div>)}
              </div>
            </article>;
          })}
          {!rows.length && <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm text-slate-500">没有符合条件的商家记录。</p>}
        </div>
        <div className="mt-4 flex items-center justify-end gap-3 text-sm text-slate-600">
          <button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 disabled:opacity-40">上一页</button>
          <span>{currentPage} / {pages}</span>
          <button disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 disabled:opacity-40">下一页</button>
        </div>
      </section>
      <p className="text-right text-xs text-slate-400">更新于 {date(data.generatedAt)}（北京时间）</p>
    </>}
  </div>;
}
