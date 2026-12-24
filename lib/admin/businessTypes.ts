export type BusinessPeriod = "today" | "7d" | "30d" | "all";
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
  support: { unread: number; awaitingReply: number } | null;
  merchants: MerchantRecord[];
};
