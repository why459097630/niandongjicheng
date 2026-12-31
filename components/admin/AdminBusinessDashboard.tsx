"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { renewalPlanIds, type BusinessDashboard, type BusinessPeriod, type CloudState } from "@/lib/admin/businessTypes";

const periods: { id: BusinessPeriod; label: string }[] = [
  { id: "today", label: "今天" }, { id: "7d", label: "近 7 天" },
  { id: "30d", label: "近 30 天" }, { id: "all", label: "全部" },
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
function PeriodStat({ label, values, hint }: {
  label: string; values: Record<BusinessPeriod, string>; hint?: string;
}) {
  return <div className={card + " min-w-0 p-3 md:p-4"}>
    <h3 className="text-sm font-semibold text-slate-700">{label}</h3>
    <dl className="mt-2 space-y-1">
      {periods.map(period => <div key={period.id} className="flex items-baseline justify-between gap-2">
        <dt className="whitespace-nowrap text-xs text-slate-500">{period.label}</dt>
        <dd className="break-all text-right text-base font-bold tabular-nums text-slate-950">{values[period.id]}</dd>
      </div>)}
    </dl>
    {hint && <p className="mt-2 text-xs text-slate-500">{hint}</p>}
  </div>;
}

export default function AdminBusinessDashboard({ view, onOpenMerchants }: {
  view: "overview" | "merchants"; onOpenMerchants: () => void;
}) {
  const [data, setData] = useState<BusinessDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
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
  function showState(state: CloudState | "expiring") {
    setSearch(""); setFilter(state); setPage(1); onOpenMerchants();
  }
  function values(get: (summary: BusinessDashboard["periods"][BusinessPeriod]) => string) {
    return Object.fromEntries(periods.map(p => [p.id, get(data!.periods[p.id])])) as Record<BusinessPeriod, string>;
  }
  const refreshButton = <button type="button" onClick={() => void refresh()} disabled={loading}
    className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
    {loading ? "加载中…" : "刷新"}
  </button>;
  return <div className="space-y-5">
    {error && <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {!data && loading && <div className={card + " p-4 text-sm text-slate-500"}>正在加载统计数据…</div>}
    {view === "overview" && <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-xl font-bold tracking-[-0.03em]">运营总览</h2>
          <p className="text-xs text-slate-500">北京时间，最近 7 天和 30 天包含今天。</p></div>
        {refreshButton}
      </div>
      {data && <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <PeriodStat label="网站访客" values={values(s => number.format(s.visitorSessions))} hint="按浏览器会话去重" />
        <PeriodStat label="页面浏览量" values={values(s => number.format(s.pageViews))} />
        <PeriodStat label="新增商家" values={values(s => number.format(s.newMerchants))} hint="新增注册账号" />
        <PeriodStat label="成功生成" values={values(s => number.format(s.generatedHubs))} hint="客户入口数" />
        <PeriodStat label="续费订单" values={values(s => number.format(s.renewalOrders))} hint="已完成" />
        <PeriodStat label="续费收入" values={values(s => money(s.revenue))} hint="已完成订单金额" />
      </div>}
    </section>}
    {data && view === "overview" && <>
      <section>
        <h2 className="mb-3 text-lg font-bold tracking-[-0.03em]">云服务状态</h2>
        {!data.cloudAvailable && <p role="status" className="mb-3 text-sm text-amber-700">云端状态暂时无法读取，请稍后刷新。</p>}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {states.filter(s => s.id !== "unknown" || data.cloud.unknown > 0).map(s =>
            <button type="button" key={s.id} onClick={() => showState(s.id)} className={card + " flex items-center justify-between gap-2 p-3 text-left transition hover:-translate-y-0.5 hover:shadow-md"}>
              <span className={"inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold " + s.style}>{s.label}</span>
              <span className="text-xl font-bold text-slate-950">{data.cloudAvailable ? number.format(data.cloud[s.id]) : "—"}</span>
            </button>)}
          <button type="button" onClick={() => showState("expiring")} title="3 天内到期，包含在试用或付费中"
            className={card + " flex items-center justify-between gap-2 p-3 text-left transition hover:-translate-y-0.5 hover:shadow-md"}>
            <span className="rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">即将到期</span>
            <span className="text-xl font-bold text-slate-950">{data.cloudAvailable ? number.format(data.cloud.expiring) : "—"}</span>
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">即将到期为 3 天内，包含在试用或付费中。</p>
      </section>
      <section aria-labelledby="renewal-plans-title" className={card + " p-4 md:p-5"}>
        <h2 id="renewal-plans-title" className="text-lg font-bold">云端续费套餐统计</h2>
        <p className="mt-1 text-xs text-slate-500">按成功续费的账号去重，同一账号购买不同套餐分别计数。累计收入按实际订单金额汇总。</p>
        <div className="mt-3 min-w-0">
          <div role="table" aria-label="续费统计明细"
            className="grid w-full grid-cols-[repeat(6,minmax(min-content,max-content))] justify-between text-sm">
            <div role="row" className="col-span-full grid grid-cols-subgrid items-center whitespace-nowrap text-xs text-slate-500">
              <div role="columnheader" className="py-2 text-left">续费套餐</div>
              {periods.map(p => <div role="columnheader" key={p.id} className="py-2 text-center">{p.label}</div>)}
              <div role="columnheader" className="py-2 text-right">累计收入</div>
            </div>
            {renewalPlanIds.map(id => {
              const plan = data.renewalPlans[id];
              return <div role="row" key={id} className="col-span-full grid grid-cols-subgrid items-center border-t border-slate-100">
                <div role="rowheader" className="whitespace-nowrap py-2 font-medium text-slate-700">{id.slice(0, -1)} 天</div>
                {periods.map(p => <div role="cell" key={p.id}
                  className="min-w-0 py-2 text-center font-semibold tabular-nums text-slate-900 [overflow-wrap:anywhere]">
                  {number.format(plan.accounts[p.id])}
                </div>)}
                <div role="cell" className="min-w-0 py-2 text-right font-semibold tabular-nums text-violet-700 [overflow-wrap:anywhere]">{money(plan.revenue)}</div>
              </div>;
            })}
          </div>
        </div>
      </section>
      <section className="grid gap-4 lg:grid-cols-2">
        <div className={card + " p-4 md:p-5"}>
          <h2 className="text-lg font-bold">网站获客漏斗</h2>
          <p className="mt-1 text-xs text-slate-500">按访问期间归组，登录账号去重。提交和成功从新版开始记录，成功可跨天。</p>
          {!data.cloudAvailable && <p className="mt-1 text-xs text-amber-700">云端不可用，成功数暂无法确认。</p>}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="text-xs text-slate-500"><tr><th className="py-2 pr-2">步骤</th>
                {periods.map(p => <th key={p.id} className="px-2 py-2 text-right">{p.label}</th>)}</tr></thead>
              <tbody>{["登录访客", "打开 Builder", "提交生成", "成功生成"].map((label, index) =>
                <tr key={label} className="border-t border-slate-100"><th scope="row" className="py-2 pr-2 font-medium text-slate-700">{label}</th>
                  {periods.map(p => { const a = data.periods[p.id].acquisition; return <td key={p.id} className="px-2 py-2 text-right tabular-nums">
                    <span className="font-semibold text-slate-900">{index === 3 && !data.cloudAvailable ? "—" : number.format(a[index])}</span>
                    <span className="block text-xs text-slate-500">{index === 3 && !data.cloudAvailable ? "—" : rate(a[index], a[0])}</span>
                  </td>; })}</tr>)}</tbody>
            </table>
          </div>
        </div>
        <div className={card + " p-4 md:p-5"}>
          <h2 className="text-lg font-bold">试用转付费</h2>
          <p className="mt-1 text-xs text-slate-500">按原定 14 天试用结束日分组，按商户 ID 统计至今成功续费，含提前续费。</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="text-xs text-slate-500"><tr><th className="py-2">期间</th><th className="px-2 py-2 text-right">试用已结束</th><th className="px-2 py-2 text-right">已续费</th><th className="py-2 text-right">转付费率</th></tr></thead>
              <tbody>{periods.map(p => { const v = data.periods[p.id]; return <tr key={p.id} className="border-t border-slate-100">
                <th scope="row" className="py-2 font-medium text-slate-700">{p.label}</th>
                <td className="px-2 py-2 text-right">{data.cloudAvailable ? number.format(v.trialMerchants) : "—"}</td>
                <td className="px-2 py-2 text-right">{data.cloudAvailable ? number.format(v.firstRenewedMerchants) : "—"}</td>
                <td className="py-2 text-right font-semibold text-violet-700">{data.cloudAvailable ? rate(v.firstRenewedMerchants, v.trialMerchants) : "—"}</td>
              </tr>; })}</tbody>
            </table>
          </div>
        </div>
      </section>
    </>}
    {view === "merchants" && <div>
      <div className="mb-3 flex justify-end">{refreshButton}</div>
      {data && !data.cloudAvailable && <p role="status" className="mb-3 text-sm text-amber-700">云端状态暂时无法读取，请稍后刷新。</p>}
    </div>}
    {data && view === "merchants" && <>
      <section className={card + " p-4 md:p-5"}>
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
              <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
                {[
                  ["生成时间", date(row.createdAt)], ["云到期时间", date(row.expiresAt)],
                  ["计划删库时间", date(row.deleteAt)], ["续费次数", data.cloudAvailable ? number.format(row.renewals) : "—"],
                  ["累计续费", data.cloudAvailable ? money(row.revenue) : "—"],
                  ["最近一次续期", row.lastRenewal ? `${date(row.lastRenewal.appliedAt)} · ${row.lastRenewal.days} 天` : "—"],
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
    </>}
    {data && <p className="text-right text-xs text-slate-400">更新于 {date(data.generatedAt)}（北京时间）</p>}
  </div>;
}
