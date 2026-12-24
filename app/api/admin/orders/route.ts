import { NextRequest, NextResponse } from "next/server";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { categoryQueries, orderCategories, type OrderFilter } from "@/lib/payments/adminOrders";

export const runtime = "nodejs";
const pageSize = 20;
const fields = [
  "id","order_kind","user_id","run_id","store_id","renew_id","price_id",
  "stripe_session_id","stripe_payment_intent_id","status","compensation_status","compensation_note",
  "amount_total","currency","paid_at","created_at","updated_at","processed_at","retry_count",
  "manual_retry_count","next_retry_at","last_retry_at","error","refund_reason","refunded_at",
  "refund_started_at","provider_refund_id","provider_refund_status","stripe_refund_id",
  "renewal_applied_at","build_started_at",
].join(",");

export async function GET(request: NextRequest) {
  const admin = await assertAdminAccess();
  if (!admin.ok) return NextResponse.json({ ok: false, error: admin.error }, { status: admin.status });
  try {
    const params = request.nextUrl.searchParams;
    const filter = (params.get("status") || "all") as OrderFilter;
    const page = Number(params.get("page") || 1);
    const search = (params.get("q") || "").trim();
    if (!Object.hasOwn(categoryQueries, filter) || !Number.isSafeInteger(page) || page < 1 || page > 100000 ||
        (search && !/^[a-zA-Z0-9_-]{1,100}$/.test(search))) {
      return NextResponse.json({ ok: false, error: "筛选条件无效。" }, { status: 400 });
    }
    const db = createAdminClient();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let list = db.from("web_stripe_orders").select(fields, { count: "exact" }).or(categoryQueries[filter])
      .order("created_at", { ascending: false }).order("id", { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1);
    if (search) list = uuid.test(search)
      ? list.or(`id.eq.${search},user_id.eq.${search}`)
      : list.eq("store_id", search);
    const [result, ...counts] = await Promise.all([
      list,
      ...orderCategories.map(category => db.from("web_stripe_orders")
        .select("id", { count: "exact", head: true }).or(categoryQueries[category])),
    ]);
    if (result.error || counts.some(item => item.error)) throw new Error("订单查询失败。");
    const stats = Object.fromEntries(orderCategories.map((category, i) => [category, counts[i].count || 0]));
    return NextResponse.json({ ok: true, items: result.data || [], total: result.count || 0, pageSize, stats });
  } catch {
    return NextResponse.json({ ok: false, error: "订单查询失败，请稍后刷新。" }, { status: 500 });
  }
}
