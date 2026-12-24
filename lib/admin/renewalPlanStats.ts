import { renewalPlanIds, type BusinessPeriod, type RenewalPlanId, type RenewalPlanSummary } from "./businessTypes";

export type RenewalPlanOrder = {
  user_id: string | null; renew_id: string | null; order_kind: string; status: string;
  amount_total: number | null; currency: string | null;
  paid_at: string | null; processed_at: string | null; created_at: string;
};

export function orderPaidTime(order: RenewalPlanOrder): number {
  return new Date(order.paid_at || order.processed_at || order.created_at).getTime();
}

export function addOrderMoney(totals: Record<string, number>, order: RenewalPlanOrder) {
  if (typeof order.amount_total !== "number" || !Number.isFinite(order.amount_total)) return;
  const currency = (order.currency || "USD").toUpperCase();
  totals[currency] = (totals[currency] || 0) + order.amount_total;
}

export function summarizeRenewalPlans(
  orders: RenewalPlanOrder[], bounds: Record<BusinessPeriod, number>,
): Record<RenewalPlanId, RenewalPlanSummary> {
  const periods: BusinessPeriod[] = ["today", "7d", "30d", "all"];
  const accounts = Object.fromEntries(renewalPlanIds.map(id => [id, {
    today: new Set<string>(), "7d": new Set<string>(), "30d": new Set<string>(), all: new Set<string>(),
  }])) as Record<RenewalPlanId, Record<BusinessPeriod, Set<string>>>;
  const revenue = Object.fromEntries(renewalPlanIds.map(id => [id, {}])) as Record<RenewalPlanId, Record<string, number>>;
  for (const order of orders) {
    if (order.order_kind !== "renew_cloud" || order.status !== "processed" ||
        !renewalPlanIds.some(id => id === order.renew_id)) continue;
    const id = order.renew_id as RenewalPlanId;
    const paid = orderPaidTime(order);
    if (!Number.isFinite(paid) || paid < bounds.all) continue;
    for (const period of periods) {
      if (paid >= bounds[period] && order.user_id) accounts[id][period].add(order.user_id);
    }
    addOrderMoney(revenue[id], order);
  }
  return Object.fromEntries(renewalPlanIds.map(id => [id, {
    accounts: Object.fromEntries(periods.map(period => [period, accounts[id][period].size])),
    revenue: revenue[id],
  }])) as Record<RenewalPlanId, RenewalPlanSummary>;
}
