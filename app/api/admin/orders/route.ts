import { NextRequest, NextResponse } from "next/server";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { appCloud } from "@/lib/build/appCloud";
import { categoryQueries, orderCategories, type OrderFilter, type AdminPaymentOrder } from "@/lib/payments/adminOrders";

export const runtime = "nodejs";
const pageSize = 20;
const fields = [
  "id","order_kind","user_id","run_id","store_id","renew_id","price_id",
  "stripe_session_id","stripe_payment_intent_id","status","compensation_status","compensation_note",
  "amount_total","currency","paid_at","created_at","updated_at","processed_at","retry_count",
  "manual_retry_count","next_retry_at","last_retry_at","error","refund_reason","refunded_at",
  "refund_started_at","provider_refund_id","provider_refund_status","stripe_refund_id",
  "renewal_applied_at","build_started_at","checkout_source","merchant_name","unpaid_closed_at",
  "payment_reversed_at","provider_reversal_event_id","reversal_cloud_state",
].join(",");

function dateBoundary(value: string | null, end: boolean) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError();
  const date = new Date(value + "T00:00:00+08:00");
  if (!Number.isFinite(date.getTime()) || new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10) !== value) throw new RangeError();
  return new Date(date.getTime() + (end ? 86400000 : 0)).toISOString();
}

export async function GET(request: NextRequest) {
  const admin = await assertAdminAccess();
  if (!admin.ok) return NextResponse.json({ ok: false, error: admin.error }, { status: admin.status });
  try {
    const params = request.nextUrl.searchParams;
    const filter = (params.get("status") || "all") as OrderFilter;
    const page = Number(params.get("page") || 1);
    const search = (params.get("q") || "").trim();
    const source = params.get("source") || "all";
    const from = dateBoundary(params.get("from"), false);
    const until = dateBoundary(params.get("to"), true);
    if (!Object.hasOwn(categoryQueries, filter) || !Number.isSafeInteger(page) || page < 1 || page > 100000 ||
        !["all","web","pwa","unknown"].includes(source) || (from && until && from >= until) ||
        (search && !/^[a-zA-Z0-9_-]{1,100}$/.test(search))) throw new RangeError();
    const db = createAdminClient();
    let list = db.from("web_stripe_orders").select(fields, { count: "exact" }).or(categoryQueries[filter])
      .or("paid_at.not.is.null,status.eq.payment_reversed").order("admin_priority").order("paid_at", { ascending: false })
      .order("id", { ascending: false }).range((page - 1) * pageSize, page * pageSize - 1);
    if (source === "unknown") list = list.is("checkout_source", null);
    else if (source !== "all") list = list.eq("checkout_source", source);
    if (from) list = list.gte("paid_at", from);
    if (until) list = list.lt("paid_at", until);
    if (search) {
      const parts = ["store_id", "stripe_session_id", "stripe_payment_intent_id"].map(k => k + ".eq." + search);
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search)) {
        parts.push("id.eq." + search, "user_id.eq." + search);
      }
      list = list.or(parts.join(","));
    }
    const [result, ...counts] = await Promise.all([
      list, ...orderCategories.map(category => db.from("web_stripe_orders")
        .select("id", { count: "exact", head: true }).or(categoryQueries[category]).or("paid_at.not.is.null,status.eq.payment_reversed")),
    ]);
    if (result.error || counts.some(item => item.error)) throw new Error("订单查询失败。");
    const items = (result.data || []) as unknown as AdminPaymentOrder[];
    const ids = items.filter(o => o.order_kind === "renew_cloud").map(o => o.id);
    const storeIds = [...new Set(items.map(o => o.store_id).filter((s): s is string => Boolean(s)))];
    let receipts = new Map<string, Record<string, unknown>>();
    let names = new Map<string, string>();
    let stores = new Map<string, Record<string, unknown>>();
    let applications: Array<Record<string, unknown>> = [];
    let heldStores = new Set<string>();
    let evidenceComplete = false;
    let cloudAvailable = true;
    if (ids.length || storeIds.length) {
      try {
        const cloud = appCloud();
        const [r, p, s, a, h, c, l] = await Promise.all([
          ids.length ? cloud.from("cloud_renewal_applications").select("order_id,store_id,service_end_at,renewal_start_at,reversed_at,previous_status,previous_write_allowed,applied_at").in("order_id", ids) : Promise.resolve({ data: [], error: null }),
          storeIds.length ? cloud.from("store_pwa_profiles").select("store_id,app_name").in("store_id", storeIds) : Promise.resolve({ data: [], error: null }),
          storeIds.length ? cloud.from("stores").select("store_id,service_end_at").in("store_id", storeIds) : Promise.resolve({ data: [], error: null }),
          storeIds.length ? cloud.from("cloud_renewal_applications").select("order_id,store_id,applied_at,reversed_at", { count: "exact" }).in("store_id", storeIds) : Promise.resolve({ data: [], error: null, count: 0 }),
          storeIds.length ? cloud.from("ndjc_renewal_holds").select("store_id,order_id", { count: "exact" }).in("store_id", storeIds) : Promise.resolve({ data: [], error: null, count: 0 }),
          storeIds.length ? cloud.from("ndjc_cleanup_claims").select("store_id", { count: "exact" }).in("store_id", storeIds) : Promise.resolve({ data: [], error: null, count: 0 }),
          storeIds.length ? cloud.from("ndjc_renewal_reversal_locks").select("store_id", { count: "exact" }).in("store_id", storeIds) : Promise.resolve({ data: [], error: null, count: 0 }),
        ]);
        if (r.error || p.error || s.error || a.error || h.error || c.error || l.error) throw new Error("Cloud unavailable");
        receipts = new Map((r.data || []).map((row: Record<string, unknown>) => [String(row.order_id), row]));
        names = new Map((p.data || []).map((row: {store_id: string; app_name: string}) => [row.store_id, row.app_name]));
        stores = new Map((s.data || []).map((row: Record<string, unknown>) => [String(row.store_id), row]));
        evidenceComplete = [a, h, c, l].every(result => result.count !== null && result.count === result.data?.length);
        applications = (a.data || []) as Array<Record<string, unknown>>;
        heldStores = new Set([...(h.data || []), ...(c.data || []), ...(l.data || [])].map((row: {store_id: string}) => row.store_id));
      } catch { cloudAvailable = false; }
    }
    const enriched = items.map(o => {
      const r = receipts.get(o.id);
      const state = !cloudAvailable ? "unknown" : r?.reversed_at ? "reversed" : r ? "applied" : "missing";
      const recordedStart = typeof r?.renewal_start_at === "string" ? r.renewal_start_at : null;
      const days = o.renew_id === "30d" ? 30 : o.renew_id === "90d" ? 90 : o.renew_id === "180d" ? 180 : 0;
      const endMs = typeof r?.service_end_at === "string" ? Date.parse(r.service_end_at) : NaN;
      const start = recordedStart || (days && Number.isFinite(endMs) ? new Date(endMs - days * 86400000).toISOString() : null);
      const store = o.store_id ? stores.get(o.store_id) : null;
      const appliedAt = typeof r?.applied_at === "string" ? Date.parse(r.applied_at) : NaN;
      const laterApplication = applications.some(a => a.store_id === o.store_id && a.order_id !== o.id && !a.reversed_at &&
        typeof a.applied_at === "string" && Date.parse(a.applied_at) >= appliedAt);
      return { ...o, merchant_name: o.merchant_name || (o.store_id && names.get(o.store_id)) || null,
        fulfillment_state: o.order_kind === "renew_cloud" ? state : undefined,
        renewal_start_at: start, renewal_end_at: r?.service_end_at || null,
        reversal_eligible: Boolean(evidenceComplete && state === "applied" && recordedStart && Date.parse(recordedStart) > Date.now() &&
          r?.previous_status && r?.previous_write_allowed !== null && r?.previous_write_allowed !== undefined &&
          store?.service_end_at === r?.service_end_at && Number.isFinite(appliedAt) && !laterApplication &&
          o.store_id && !heldStores.has(o.store_id)) };
    });
    const stats = Object.fromEntries(orderCategories.map((category, i) => [category, counts[i].count || 0]));
    return NextResponse.json({ ok: true, items: enriched, total: result.count || 0, pageSize, stats });
  } catch (error) {
    if (error instanceof RangeError) return NextResponse.json({ ok: false, error: "筛选条件无效。" }, { status: 400 });
    return NextResponse.json({ ok: false, error: "订单查询失败，请稍后刷新。" }, { status: 500 });
  }
}
