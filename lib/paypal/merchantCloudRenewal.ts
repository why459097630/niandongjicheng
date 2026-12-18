import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

export async function authorizeMerchantRenewal(token: string, storeId: string) {
  if (!token || !storeId) throw new RenewalRequestError(401, "Merchant sign-in required.");
  const cloud = createClient(required("APP_CLOUD_SUPABASE_URL"), required("APP_CLOUD_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await cloud.auth.getUser(token);
  if (authError || !auth.user || auth.user.is_anonymous) throw new RenewalRequestError(401, "Please sign in again.");

  const [membership, store] = await Promise.all([
    cloud.from("store_memberships").select("store_id").eq("store_id", storeId)
      .eq("auth_user_id", auth.user.id).eq("is_active", true).maybeSingle(),
    cloud.from("stores").select("store_id, plan_type, service_status, service_end_at, delete_at")
      .eq("store_id", storeId).maybeSingle(),
  ]);
  if (membership.error || store.error) throw new Error("Unable to verify cloud store.");
  if (!membership.data || !store.data) throw new RenewalRequestError(403, "This store is unavailable to this account.");
  const row = store.data;
  if (row.plan_type !== "paid") throw new RenewalRequestError(403, "Trial stores do not support paid cloud renewal.");
  if (row.service_status === "deleted" || (row.delete_at && Date.parse(row.delete_at) <= Date.now())) {
    throw new RenewalRequestError(403, "This cloud store can no longer be renewed.");
  }

  // Web orders belong to the original Web account. Resolve it from trusted builds,
  // only after verifying the current App Cloud account owns this store.
  const { data: builds, error } = await createAdminClient().from("builds")
    .select("user_id, plan").eq("store_id", storeId).eq("status", "success").limit(2);
  if (error) throw new Error("Unable to verify Web build ownership.");
  const owners = new Set((builds || []).filter(b => b.plan !== "free" && b.user_id).map(b => String(b.user_id)));
  if (owners.size !== 1 || (builds || []).some(b => b.plan === "free" || !b.user_id)) {
    throw new RenewalRequestError(403, "A unique paid Web build was not found for this store.");
  }
  return { userId: [...owners][0], store: row };
}

export async function checkMerchantRenewalReadiness() {
  const cloud = createClient(required("APP_CLOUD_SUPABASE_URL"), required("APP_CLOUD_SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [store, orders] = await Promise.all([
    cloud.from("stores").select("store_id").limit(0),
    createAdminClient().from("web_stripe_orders").select("id").limit(0),
  ]);
  return !store.error && !orders.error;
}
