const day = 86400000;

type View = { user_id: string | null; viewed_at: string };
type Event = {
  user_id: string | null; run_id: string | null; event_name: string;
  occurred_at: string; metadata: Record<string, unknown> | null;
};
type Build = { user_id: string; run_id: string; store_id: string | null; status: string; plan: string };
type Store = { store_id: string; service_start_at: string | null; service_end_at: string | null };
type Order = {
  store_id: string | null; order_kind: string; status: string;
  paid_at: string | null; processed_at: string | null; created_at: string;
};

function time(value: string | null | undefined) {
  return value ? Date.parse(value) : NaN;
}

function activated(store: Store | undefined) {
  return !!store && Number.isFinite(time(store.service_start_at)) && Number.isFinite(time(store.service_end_at));
}

// Follow visitors who visited during the period through their subsequent actions.
// A completed attempt must match its own run and an activated cloud store.
export function acquisitionFunnel(
  views: View[], events: Event[], builds: Build[], stores: Map<string, Store>,
  since: number, now: number,
): number[] {
  const visits = new Map<string, number>();
  for (const view of views) {
    const at = time(view.viewed_at);
    if (view.user_id && at >= since && at <= now) {
      visits.set(view.user_id, Math.min(visits.get(view.user_id) ?? Infinity, at));
    }
  }
  const builders = new Map<string, number[]>();
  const attempts = new Map<string, Event[]>();
  for (const event of events) {
    if (!event.user_id || time(event.occurred_at) > now) continue;
    if (event.event_name === "builder_opened") {
      const times = builders.get(event.user_id) || [];
      times.push(time(event.occurred_at));
      builders.set(event.user_id, times);
    } else if (event.event_name === "build_started" && event.run_id && event.metadata?.source === "hub_generation") {
      const list = attempts.get(event.user_id) || [];
      list.push(event);
      attempts.set(event.user_id, list);
    }
  }
  const confirmedRuns = new Map<string, string>();
  for (const build of builds) {
    if (build.status === "success" && build.store_id && activated(stores.get(build.store_id))) {
      confirmedRuns.set(build.run_id, build.user_id);
    }
  }
  const counts = [visits.size, 0, 0, 0];
  for (const [user, visit] of visits) {
    const opened = (builders.get(user) || []).filter(t => t >= visit).sort((a, b) => a - b)[0];
    if (opened === undefined) continue;
    counts[1]++;
    const submitted = (attempts.get(user) || []).filter(e => time(e.occurred_at) >= opened);
    if (!submitted.length) continue;
    counts[2]++;
    if (submitted.some(e => e.run_id && confirmedRuns.get(e.run_id) === user)) counts[3]++;
  }
  return counts;
}

// Each store has its own trial. Cohorts are grouped by the original trial end.
export function trialConversion(
  builds: Build[], stores: Map<string, Store>, orders: Order[], since: number, now: number,
) {
  const eligible = new Map<string, number>();
  for (const build of builds) {
    if (build.status !== "success" || build.plan?.toLowerCase() !== "free" || !build.store_id) continue;
    const store = stores.get(build.store_id);
    if (!activated(store)) continue;
    const start = time(store?.service_start_at);
    const end = start + 14 * day;
    if (end >= since && end <= now) eligible.set(build.store_id, start);
  }
  const renewed = new Set<string>();
  for (const order of orders) {
    if (order.order_kind !== "renew_cloud" || order.status !== "processed" || !order.store_id) continue;
    const start = eligible.get(order.store_id);
    const paid = time(order.paid_at || order.processed_at || order.created_at);
    if (start !== undefined && paid >= start && paid <= now) renewed.add(order.store_id);
  }
  return { trialMerchants: eligible.size, firstRenewedMerchants: renewed.size };
}
