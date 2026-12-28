import { randomUUID } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cloudRpc } from "@/lib/build/appCloud";
import { provisionStore } from "@/lib/build/provisionStore";
import { createRunId, startPwaGeneration } from "@/lib/pwa/startPwaGeneration";
import { insertOperationLog } from "@/lib/build/storage";
import type { BuildRequest } from "@/lib/build/types";

export class GenerationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function isGenerationAdmin(user: User) {
  const providers: unknown = user.app_metadata?.providers;
  const google = user.app_metadata?.provider === "google" ||
    (Array.isArray(providers) && providers.includes("google"));
  return google && !!user.email_confirmed_at && user.email?.trim().toLowerCase() === "whywhy9264@gmail.com";
}

export async function generateFreeHub(web: SupabaseClient, user: User, input: BuildRequest & {
  adminName: string; adminPassword: string; iconDataUrl?: string | null;
}) {
  const email = user.email?.trim().toLowerCase();
  if (!email || !user.email_confirmed_at) {
    throw new GenerationError(401, "Please sign in with a verified Web account.");
  }
  const adminEmail = input.adminName.trim().toLowerCase();
  if (adminEmail.length < 5 || adminEmail.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
    throw new GenerationError(400, "Enter a valid merchant admin email.");
  }
  const unlimited = isGenerationAdmin(user);
  let existingStoreIds: string[] = [];
  if (!unlimited) {
    const { data, error } = await web.from("builds").select("store_id")
      .eq("user_id", user.id).eq("status", "success").not("store_id", "is", null)
      .gte("created_at", new Date(Date.now() - 86400000).toISOString()).limit(1000);
    if (error) throw new Error("Generation history is unavailable.");
    existingStoreIds = (data || []).map(row => String(row.store_id));
  }
  const requestId = randomUUID();
  const runId = createRunId();
  // Record the submission before provisioning. A run ID links it to the eventual build.
  await insertOperationLog(web, {
    userId: user.id, runId, eventName: "build_started", pagePath: "/api/start-build",
    metadata: { source: "hub_generation", requestId },
  }).catch(error => console.error("Unable to record generation submission", error));
  let storeId: string | null = null;
  let reserved = false;
  let generated = false;
  try {
    reserved = !!await cloudRpc("ndjc_reserve_generation", {
      p_user_id: user.id, p_request_id: requestId, p_unlimited: unlimited, p_existing_store_ids: existingStoreIds,
    });
    if (!reserved) throw new GenerationError(429, "You can generate up to 3 shops in a rolling 24-hour period.");
    const provision = await provisionStore({
      module: input.module, plan: "free", adminName: adminEmail, adminPassword: input.adminPassword,
    });
    if (!provision.ok) throw new GenerationError(400, provision.error);
    storeId = provision.storeId;
    await cloudRpc("ndjc_attach_generation", { p_request_id: requestId, p_store_id: storeId });
    const result = await startPwaGeneration(web, {
      ...input, plan: "free", storeId, userId: user.id, runId, merchantEmail: email,
      buildPriority: unlimited ? "admin" : "free",
    }, { startAlreadyLogged: true });
    if (!result.ok) throw new GenerationError(400, result.error || "Generation failed.");
    generated = true;
    const activate = () => cloudRpc("ndjc_activate_store", { p_store_id: storeId, p_request_id: requestId });
    try { await activate(); } catch { await activate(); }
    return { ...result, storeId };
  } catch (error) {
    if (reserved && !generated) await cloudRpc("ndjc_abort_generation", { p_request_id: requestId, p_store_id: storeId }).catch(console.error);
    if (!generated) {
      await insertOperationLog(web, {
        userId: user.id, runId, eventName: "build_failed", pagePath: "/api/start-build",
        metadata: { source: "hub_generation", reason: error instanceof GenerationError ? "rejected" : "generation_error" },
      }).catch(logError => console.error("Unable to record generation failure", logError));
    }
    throw error;
  }
}

