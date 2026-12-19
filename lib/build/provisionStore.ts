import { randomUUID } from "node:crypto";
import { appCloud, cloudRpc } from "@/lib/build/appCloud";

export type ProvisionStoreInput = {
  module: string;
  plan: string;
  adminName: string;
  adminPassword: string;
};

export type ProvisionStoreResult =
  | { ok: true; storeId: string; authUserId: string; planType: "standard"; moduleType: string }
  | { ok: false; error: string };

export async function provisionStore(input: ProvisionStoreInput): Promise<ProvisionStoreResult> {
  const email = input.adminName.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 100 ||
      input.adminPassword.length < 6 || input.adminPassword.length > 64) {
    return { ok: false, error: "Invalid merchant email or password." };
  }
  const moduleType = input.module.trim().toLowerCase().replace(/^feature-/, "") || "showcase";
  const planType = "standard" as const;
  const legacyPaid = input.plan !== "free";
  const cloud = appCloud();
  try {
    const created = await cloud.auth.admin.createUser({
      email, password: input.adminPassword, email_confirm: true,
    });
    let authUserId = created.data.user?.id;
    if (created.error) {
      const verifier = appCloud();
      const signed = await verifier.auth.signInWithPassword({ email, password: input.adminPassword });
      if (signed.error || !signed.data.user) {
        return { ok: false, error: "This merchant account already exists or could not be verified. Check the password." };
      }
      authUserId = signed.data.user.id;
      await verifier.auth.signOut({ scope: "local" });
    }
    if (!authUserId) throw new Error("Merchant account could not be created.");
    const allocation = await cloudRpc("allocate_store_id", { p_module_type: moduleType, p_plan_type: planType });
    const storeId = String(allocation?.store_id || "");
    if (!storeId) throw new Error("Store number allocation failed.");
    const now = new Date();
    const paidEnd = new Date(now.getTime() + 30 * 86400000);
    const { error: storeError } = await cloud.from("stores").insert({
      store_id: storeId, module_type: moduleType, plan_type: planType,
      service_status: legacyPaid ? "active" : "read_only",
      is_write_allowed: legacyPaid, service_start_at: now.toISOString(),
      service_end_at: legacyPaid ? paidEnd.toISOString() : null,
      delete_at: legacyPaid ? new Date(paidEnd.getTime() + 14 * 86400000).toISOString() : null,
    });
    if (storeError) throw new Error(storeError.message);
    const { error: membershipError } = await cloud.from("store_memberships").insert({
      store_id: storeId, auth_user_id: authUserId, login_name: email, is_active: true,
    });
    if (membershipError) {
      if (!legacyPaid) await cloudRpc("ndjc_abort_generation", { p_request_id: randomUUID(), p_store_id: storeId });
      throw new Error(membershipError.message);
    }
    return { ok: true, storeId, authUserId, planType, moduleType };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Store provisioning failed." };
  }
}
