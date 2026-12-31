import { NextResponse } from "next/server";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { appCloud } from "@/lib/build/appCloud";
import { acquisitionFunnel, trialConversion } from "@/lib/admin/businessFunnels";
import { addOrderMoney, orderPaidTime, summarizeRenewalPlans } from "@/lib/admin/renewalPlanStats";
import { summarizeRenewals, type RenewalOrderEvidence, type RenewalReceiptEvidence } from "@/lib/payments/renewalPresentation";
import type {
  BusinessDashboard, BusinessPeriod, BusinessSummary, CloudState, MerchantRecord,
} from "@/lib/admin/businessTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Profile = { id: string; email: string | null; created_at: string };
type Build = {
  id: string; user_id: string; run_id: string; app_name: string; store_id: string | null;
  status: string; plan: string; created_at: string; completed_at: string | null;
};
type View = { id: string; user_id: string | null; session_id: string | null; page_path: string | null; viewed_at: string };
type Event = {
  id: string; user_id: string | null; run_id: string | null; event_name: string;
  occurred_at: string; metadata: Record<string, unknown> | null;
};
type Order = RenewalOrderEvidence & {
  id: string; user_id: string; store_id: string | null; order_kind: string; renew_id: string | null;
  status: string; amount_total: number | null; currency: string | null;
  paid_at: string | null; processed_at: string | null; created_at: string;
};
type Store = {
  store_id: string; service_status: string; service_start_at: string | null;
  service_end_at: string | null; delete_at: string | null; created_at: string | null;
};

// Supabase limits each response. Read every page so totals do not silently stop at 1,000.
async function readAll<T>(
  query: (start: number, end: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  const size = 500;
  for (let start = 0; ; start += size) {
    const { data, error } = await query(start, start + size - 1);
    if (error) throw new Error(error.message);
    if (!Array.isArray(data)) throw new Error("Invalid statistics response.");
    rows.push(...data as T[]);
    if (data.length < size) return rows;
  }
}

const day = 86400000;
function timestamp(value: string | null | undefined): number {
  if (!value) return NaN;
  return new Date(value).getTime();
}

function isRenewal(order: Order) {
  return order.order_kind === "renew_cloud" && order.status === "processed";
}

export async function GET() {
  const access = await assertAdminAccess();
  if (!access.ok) return NextResponse.json({ ok: false, error: access.error }, { status: access.status });

  try {
    const web = createAdminClient();
    const cloudResult = (async () => {
      try {
        const cloud = appCloud();
        const stores = await readAll<Store>((a, b) => cloud.from("stores")
          .select("store_id,service_status,service_start_at,service_end_at,delete_at,created_at")
          .order("store_id").range(a, b));
        const receipts = await readAll<RenewalReceiptEvidence>((a, b) => cloud.from("cloud_renewal_applications")
          .select("order_id,store_id,renew_id,applied_at,reversed_at").order("order_id").range(a, b));
        return { available: true, stores, receipts };
      } catch (error) {
        console.error("Admin business cloud read failed", error);
        return { available: false, stores: [] as Store[], receipts: [] as RenewalReceiptEvidence[] };
      }
    })();
    const [profiles, builds, allViews, events, orders, cloud] = await Promise.all([
      readAll<Profile>((a, b) => web.from("profiles").select("id,email,created_at").order("id").range(a, b)),
      readAll<Build>((a, b) => web.from("builds")
        .select("id,user_id,run_id,app_name,store_id,status,plan,created_at,completed_at").order("id").range(a, b)),
      readAll<View>((a, b) => web.from("page_view_logs")
        .select("id,user_id,session_id,page_path,viewed_at").order("id").range(a, b)),
      readAll<Event>((a, b) => web.from("user_operation_logs")
        .select("id,user_id,run_id,event_name,occurred_at,metadata").in("event_name", ["builder_opened", "build_started"])
        .order("id").range(a, b)),
      readAll<Order>((a, b) => web.from("web_stripe_orders")
        .select("id,user_id,store_id,order_kind,renew_id,status,amount_total,currency,paid_at,processed_at,created_at,stripe_payment_intent_id,compensation_status,renewal_applied_at,refunded_at,refund_started_at,provider_refund_id,stripe_refund_id,payment_reversed_at,unpaid_closed_at")
        .eq("order_kind", "renew_cloud").order("id").range(a, b)),
      cloudResult,
    ]);

    const now = Date.now();
    // Calendar periods use China Standard Time. The 7 and 30 day periods include today.
    const today = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000;
    const bounds: Record<BusinessPeriod, number> = { today, "7d": today - 6 * day, "30d": today - 29 * day, all: 0 };
    const views = allViews.filter(row => row.page_path && !/^\/(admin|api)(\/|$)/.test(row.page_path));
    const successful = builds.filter(row => row.status === "success" && row.store_id);
    const renewals = orders.filter(isRenewal);
    const cloudById = new Map(cloud.stores.map(row => [row.store_id, row]));
    function summarize(since: number): BusinessSummary {
      const periodViews = views.filter(row => timestamp(row.viewed_at) >= since);
      const periodOrders = renewals.filter(row => orderPaidTime(row) >= since);
      const revenue: Record<string, number> = {};
      periodOrders.forEach(row => addOrderMoney(revenue, row));
      return {
        visitorSessions: new Set(periodViews.map(row => row.session_id).filter(Boolean)).size,
        pageViews: periodViews.length,
        newMerchants: profiles.filter(row => timestamp(row.created_at) >= since).length,
        generatedHubs: new Set(successful.filter(row => timestamp(row.completed_at || row.created_at) >= since).map(row => row.store_id)).size,
        renewalOrders: periodOrders.length, revenue,
        acquisition: acquisitionFunnel(views, events, successful, cloudById, since, now),
        ...trialConversion(successful, cloudById, renewals, since, now),
      };
    }

    const profileById = new Map(profiles.map(row => [row.id, row]));
    const renewalSummaries = summarizeRenewals(orders, cloud.receipts, cloud.available);
    const cloudCounts: BusinessDashboard["cloud"] = { trial: 0, active: 0, expired: 0, deleted: 0, unknown: 0, expiring: 0 };
    const seenStores = new Set<string>();
    const merchants: MerchantRecord[] = [];
    for (const build of [...successful].sort((a, b) => timestamp(b.created_at) - timestamp(a.created_at))) {
      const id = build.store_id!;
      if (seenStores.has(id)) continue;
      seenStores.add(id);
      const store = cloudById.get(id);
      const renewal = renewalSummaries.get(id);
      const paid = renewal?.effectiveOrders || [];
      const end = timestamp(store?.service_end_at);
      let status: CloudState = "unknown";
      if (store) {
        if (store.service_status === "deleted") status = "deleted";
        else if (store.service_status === "read_only" || (Number.isFinite(end) && end <= now)) status = "expired";
        else if (store.service_status === "active") status = paid.length || (build.plan && build.plan.toLowerCase() !== "free") ? "active" : "trial";
      }
      const expiring = (status === "trial" || status === "active") && end > now && end <= now + 3 * day;
      cloudCounts[status]++;
      if (expiring) cloudCounts.expiring++;
      const revenue: Record<string, number> = {};
      paid.forEach(row => addOrderMoney(revenue, row));
      merchants.push({
        storeId: id, name: build.app_name || id, email: profileById.get(build.user_id)?.email || null,
        createdAt: build.completed_at || build.created_at, status, expiring,
        expiresAt: store?.service_end_at || null, deleteAt: store?.delete_at || null,
        renewals: paid.length, revenue, lastRenewal: renewal?.lastRenewal ?? null,
      });
    }
    const result: BusinessDashboard = {
      ok: true, generatedAt: new Date(now).toISOString(),
      periods: { today: summarize(bounds.today), "7d": summarize(bounds["7d"]), "30d": summarize(bounds["30d"]), all: summarize(bounds.all) },
      cloud: cloudCounts, cloudAvailable: cloud.available, merchants,
      renewalPlans: summarizeRenewalPlans(renewals, bounds),
    };
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Admin business statistics failed", error);
    return NextResponse.json({ ok: false, error: "统计数据加载失败，请稍后重试。" }, { status: 500 });
  }
}
