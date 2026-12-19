import { createClient } from "@supabase/supabase-js";

export function appCloud() {
  const url = process.env.APP_CLOUD_SUPABASE_URL?.trim();
  const key = process.env.APP_CLOUD_SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) throw new Error("App Cloud is not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function cloudRpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await appCloud().rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}
