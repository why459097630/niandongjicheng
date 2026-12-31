export type BusinessPeriod = "today" | "7d" | "30d" | "all";
export const renewalPlanIds = ["30d", "90d", "180d"] as const;
export type RenewalPlanId = typeof renewalPlanIds[number];
export type RenewalPlanSummary = {
  accounts: Record<BusinessPeriod, number>;
  revenue: Record<string, number>;
};
export type CloudState = "trial" | "active" | "expired" | "deleted" | "unknown";

export type MerchantRecord = {
  storeId: string;
  name: string;
  email: string | null;
  createdAt: string;
  status: CloudState;
  expiring: boolean;
  expiresAt: string | null;
  deleteAt: string | null;
  renewals: number;
  lastRenewal?: { appliedAt: string; days: number } | null;
  revenue: Record<string, number>;
};

export type BusinessSummary = {
  visitorSessions: number;
  pageViews: number;
  newMerchants: number;
  generatedHubs: number;
  renewalOrders: number;
  revenue: Record<string, number>;
  acquisition: number[];
  trialMerchants: number;
  firstRenewedMerchants: number;
};

export type BusinessDashboard = {
  ok: true;
  generatedAt: string;
  periods: Record<BusinessPeriod, BusinessSummary>;
  cloud: Record<CloudState, number> & { expiring: number };
  cloudAvailable: boolean;
  merchants: MerchantRecord[];
  renewalPlans: Record<RenewalPlanId, RenewalPlanSummary>;
};
