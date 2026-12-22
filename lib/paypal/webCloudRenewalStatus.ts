import { createClient } from "@supabase/supabase-js";

export type WebCloudRenewalStore = {
  store_id: string;
  service_status: string;
  service_end_at: string | null;
  delete_at: string | null;
};

export async function getWebCloudRenewalStore(storeId: string): Promise<WebCloudRenewalStore | null> {
  const url = process.env.APP_CLOUD_SUPABASE_URL?.trim();
  const key = process.env.APP_CLOUD_SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) throw new Error("Cloud service is unavailable.");
  const cloud = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await cloud.from("stores")
    .select("store_id, service_status, service_end_at, delete_at").eq("store_id", storeId).maybeSingle();
  if (error) throw new Error("Unable to verify cloud service.");
  return data as WebCloudRenewalStore | null;
}
