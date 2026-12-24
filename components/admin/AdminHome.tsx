"use client";

import { useEffect, useState } from "react";
import SiteHeader from "@/components/layout/SiteHeader";
import AdminChatPanel from "@/components/chat/AdminChatPanel";
import AdminBusinessDashboard from "@/components/admin/AdminBusinessDashboard";
import AdminOrdersPanel from "@/components/admin/AdminOrdersPanel";

const tabs = [
  { id: "overview", label: "运营总览" },
  { id: "merchants", label: "商家记录" },
  { id: "orders", label: "支付处理" },
  { id: "chat", label: "客服聊天" },
] as const;
type Tab = (typeof tabs)[number]["id"];

export default function AdminHome() {
  const [access, setAccess] = useState<"loading" | "allowed" | "denied">("loading");
  const [tab, setTab] = useState<Tab>("overview");
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/access", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!controller.signal.aborted) setAccess(response.ok && body.ok && body.isAdmin ? "allowed" : "denied");
      })
      .catch(() => { if (!controller.signal.aborted) setAccess("denied"); });
    return () => controller.abort();
  }, []);
  if (access !== "allowed") return <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6">
    <div className="rounded-[32px] border border-white bg-white/80 p-8 text-center shadow-[0_20px_60px_rgba(15,23,42,0.08)]">
      <h1 className="text-xl font-bold text-slate-900">{access === "loading" ? "正在验证管理员权限…" : "你没有权限访问这个后台页"}</h1>
      {access === "denied" && <a href="/" className="mt-4 inline-block text-sm text-sky-700">返回首页</a>}
    </div>
  </main>;
  return <main className="min-h-screen bg-[#f8fafc] text-slate-900">
    <div className="fixed inset-0 -z-10 bg-[linear-gradient(135deg,#ffffff_0%,#f1f5f9_45%,#e2e8f0_100%),radial-gradient(circle_at_top,rgba(168,85,247,0.10),transparent_36%),radial-gradient(circle_at_right,rgba(59,130,246,0.08),transparent_28%)]" />
    <SiteHeader compact nextPath="/admin" />
    <div className="mx-auto max-w-7xl px-4 pb-12 pt-4 md:px-6">
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[22px] border border-white/70 bg-white/80 px-5 py-3 shadow-[0_10px_30px_rgba(15,23,42,0.05)] backdrop-blur-xl">
        <div className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-xs font-semibold tracking-[0.14em] text-violet-600">NDJC 后台</div>
        <h1 className="text-2xl font-extrabold tracking-[-0.05em] text-slate-950 md:text-3xl">运营后台</h1>
        <p className="text-sm text-slate-500">查看商家增长、云服务和续费情况</p>
      </header>
      <nav aria-label="后台栏目" className="mb-4 flex flex-wrap gap-2">
        {tabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined}
          onClick={() => setTab(item.id)}
          className={"rounded-full px-4 py-2.5 text-sm font-semibold transition " +
            (tab === item.id ? "bg-slate-950 text-white shadow-md" : "border border-white/70 bg-white/80 text-slate-600 hover:text-slate-950")}>{item.label}</button>)}
      </nav>
      {(tab === "overview" || tab === "merchants") && <AdminBusinessDashboard view={tab} onOpenMerchants={() => setTab("merchants")} />}
      {tab === "orders" && <AdminOrdersPanel />}
      {tab === "chat" && <section className="rounded-[28px] border border-white/70 bg-white/80 p-3 shadow-[0_18px_50px_rgba(15,23,42,0.06)] backdrop-blur-xl md:p-4"><AdminChatPanel /></section>}
    </div>
  </main>;
}
