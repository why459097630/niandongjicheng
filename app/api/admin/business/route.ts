import { NextResponse } from "next/server";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { createAdminClient } from "@/lib/supabase/admin";
import { appCloud } from "@/lib/build/appCloud";
import type {
  BusinessDashboard, BusinessPeriod, BusinessSummary, CloudState, MerchantRecord,
} from "@/lib/admin/businessTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Profile = { id: string; email: string | null; created_at: string };
type Build = {
  id: string; user_id: string; app_name: string; store_id: string | null;
  status: string; plan: string; created_at: string; completed_at: string | null;
};
type View = { id: string; user_id: string | null; session_id: string | null; page_path: string | null; viewed_at: string };
type Event = { id: string; user_id: string | null; event_name: string; occurred_at: string };
type Order = {
  id: string; user_id: string; store_id: string | null; order_kind: string;
  status: string; amount_total: number | null; currency: string | null;
  paid_at: string | null; processed_at: string | null; created_at: string;
};
type Store = {
  store_id: string; service_status: string; service_start_at: string | null;
  service_end_at: string | null; delete_at: string | null; created_at: string | null;
};
type Conversation = {
  id: string; user_id: string | null; guest_session_id: string | null; status: string;
  last_message_at: string | null; updated_at: string; admin_unread_count: number | null;
};
type Message = { id: string; conversation_id: string; sender_role: string; created_at: string };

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

function addMoney(totals: Record<string, number>, order: Order) {
  if (typeof order.amount_total !== "number" || !Number.isFinite(order.amount_total)) return;
  const currency = (order.currency || "USD").toUpperCase();
  totals[currency] = (totals[currency] || 0) + order.amount_total;
}

function paidTime(order: Order) {
  return timestamp(order.paid_at || order.processed_at || order.created_at);
}

function isRenewal(order: Order) {
  return order.order_kind === "renew_cloud" && order.status === "processed";
}

function acquisitionFunnel(views: View[], events: Event[], builds: Build[], since: number): number[] {
  const stages = new Map<string, number[][]>();
  function add(user: string | null, stage: number, time: number) {
    if (!user || !Number.isFinite(time) || time < since) return;
    const values = stages.get(user) || [[], [], [], []];
    values[stage].push(time);
    stages.set(user, values);
  }
  for (const view of views) add(view.user_id, 0, timestamp(view.viewed_at));
  for (const event of events) {
    if (event.event_name === "builder_opened") add(event.user_id, 1, timestamp(event.occurred_at));
    if (event.event_name === "build_started") add(event.user_id, 2, timestamp(event.occurred_at));
  }
  for (const build of builds) {
    if (build.status === "success" && build.store_id) {
      add(build.user_id, 3, timestamp(build.completed_at || build.created_at));
    }
  }
  const counts = [0, 0, 0, 0];
  for (const stagesForUser of stages.values()) {
    let previous = since;
    for (let i = 0; i < 4; i++) {
      const next = stagesForUser[i].filter(time => time >= previous).sort((a, b) => a - b)[0];
      if (next === undefined) break;
      counts[i]++;
      previous = next;
    }
  }
  return counts;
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
        return { available: true, stores };
      } catch (error) {
        console.error("Admin business cloud read failed", error);
        return { available: false, stores: [] as Store[] };
      }
    })();
    const supportResult = (async () => {
      try {
        const [conversations, messages] = await Promise.all([
          readAll<Conversation>((a, b) => web.from("support_conversations")
            .select("id,user_id,guest_session_id,status,last_message_at,updated_at,admin_unread_count").order("id").range(a, b)),
          readAll<Message>((a, b) => web.from("support_messages")
            .select("id,conversation_id,sender_role,created_at").order("id").range(a, b)),
        ]);
        const latestMessage = new Map<string, Message>();
        for (const message of messages) {
          const prev = latestMessage.get(message.conversation_id);
          if (!prev || timestamp(message.created_at) > timestamp(prev.created_at) ||
            (message.created_at === prev.created_at && message.id > prev.id)) latestMessage.set(message.conversation_id, message);
        }
        const unique = new Map<string, Conversation>();
        for (const item of conversations) {
          const key = item.user_id ? "user:" + item.user_id : item.guest_session_id ? "guest:" + item.guest_session_id : item.id;
          const prev = unique.get(key);
          if (!prev || timestamp(item.last_message_at || item.updated_at) >= timestamp(prev.last_message_at || prev.updated_at)) unique.set(key, item);
        }
        const items = [...unique.values()];
        return {
          unread: items.reduce((n, item) => n + (item.admin_unread_count || 0), 0),
          awaitingReply: items.filter(item => item.status === "open" && latestMessage.get(item.id)?.sender_role === "user").length,
        };
      } catch (error) {
        console.error("Admin support summary failed", error);
        return null;
      }
    })();
    const [profiles, builds, allViews, events, orders, cloud, support] = await Promise.all([
      readAll<Profile>((a, b) => web.from("profiles").select("id,email,created_at").order("id").range(a, b)),
      readAll<Build>((a, b) => web.from("builds")
        .select("id,user_id,app_name,store_id,status,plan,created_at,completed_at").order("id").range(a, b)),
      readAll<View>((a, b) => web.from("page_view_logs")
        .select("id,user_id,session_id,page_path,viewed_at").order("id").range(a, b)),
      readAll<Event>((a, b) => web.from("user_operation_logs")
        .select("id,user_id,event_name,occurred_at").in("event_name", ["builder_opened", "build_started"])
        .order("id").range(a, b)),
      readAll<Order>((a, b) => web.from("web_stripe_orders")
        .select("id,user_id,store_id,order_kind,status,amount_total,currency,paid_at,processed_at,created_at")
        .eq("order_kind", "renew_cloud").order("id").range(a, b)),
      cloudResult,
      supportResult,
    ]);

    const now = Date.now();
    // Calendar periods use China Standard Time. The 7 and 30 day periods include today.
    const today = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000;
    const bounds: Record<BusinessPeriod, number> = { today, "7d": today - 6 * day, "30d": today - 29 * day, all: 0 };
    const views = allViews.filter(row => row.page_path && !/^\/(admin|api)(\/|$)/.test(row.page_path));
    const successful = builds.filter(row => row.status === "success" && row.store_id);
    const renewals = orders.filter(isRenewal);
    const firstBuildByUser = new Map<string, number>();
    for (const build of successful) {
      if (build.plan?.toLowerCase() !== "free") continue;
      const time = timestamp(build.completed_at || build.created_at);
      if (Number.isFinite(time)) firstBuildByUser.set(build.user_id, Math.min(firstBuildByUser.get(build.user_id) ?? Infinity, time));
    }
    const renewedAfterTrial = new Set<string>();
    for (const order of renewals) {
      const time = paidTime(order);
      const trial = firstBuildByUser.get(order.user_id);
      if (trial !== undefined && Number.isFinite(time) && time >= trial) renewedAfterTrial.add(order.user_id);
    }
    function summarize(since: number): BusinessSummary {
      const periodViews = views.filter(row => timestamp(row.viewed_at) >= since);
      const periodOrders = renewals.filter(row => paidTime(row) >= since);
      const revenue: Record<string, number> = {};
      periodOrders.forEach(row => addMoney(revenue, row));
      const cohort = [...firstBuildByUser].filter(([, time]) => time >= since);
      return {
        visitorSessions: new Set(periodViews.map(row => row.session_id).filter(Boolean)).size,
        pageViews: periodViews.length,
        newMerchants: profiles.filter(row => timestamp(row.created_at) >= since).length,
        generatedHubs: new Set(successful.filter(row => timestamp(row.completed_at || row.created_at) >= since).map(row => row.store_id)).size,
        renewalOrders: periodOrders.length, revenue,
        acquisition: acquisitionFunnel(views, events, successful, since),
        trialMerchants: cohort.length,
        firstRenewedMerchants: cohort.filter(([user]) => renewedAfterTrial.has(user)).length,
      };
    }

    const cloudById = new Map(cloud.stores.map(row => [row.store_id, row]));
    const profileById = new Map(profiles.map(row => [row.id, row]));
    const renewByStore = new Map<string, Order[]>();
    for (const order of renewals) {
      if (!order.store_id) continue;
      const list = renewByStore.get(order.store_id) || [];
      list.push(order);
      renewByStore.set(order.store_id, list);
    }
    const cloudCounts: BusinessDashboard["cloud"] = { trial: 0, active: 0, expired: 0, deleted: 0, unknown: 0, expiring: 0 };
    const seenStores = new Set<string>();
    const merchants: MerchantRecord[] = [];
    for (const build of [...successful].sort((a, b) => timestamp(b.created_at) - timestamp(a.created_at))) {
      const id = build.store_id!;
      if (seenStores.has(id)) continue;
      seenStores.add(id);
      const store = cloudById.get(id);
      const paid = renewByStore.get(id) || [];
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
      paid.forEach(row => addMoney(revenue, row));
      merchants.push({
        storeId: id, name: build.app_name || id, email: profileById.get(build.user_id)?.email || null,
        createdAt: build.completed_at || build.created_at, status, expiring,
        expiresAt: store?.service_end_at || null, deleteAt: store?.delete_at || null,
        renewals: paid.length, revenue,
      });
    }
    const result: BusinessDashboard = {
      ok: true, generatedAt: new Date(now).toISOString(),
      periods: { today: summarize(bounds.today), "7d": summarize(bounds["7d"]), "30d": summarize(bounds["30d"]), all: summarize(bounds.all) },
      cloud: cloudCounts, cloudAvailable: cloud.available, support, merchants,
    };
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Admin business statistics failed", error);
    return NextResponse.json({ ok: false, error: "统计数据加载失败，请稍后重试。" }, { status: 500 });
  }
}
