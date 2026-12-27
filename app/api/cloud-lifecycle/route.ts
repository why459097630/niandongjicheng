import { appCloud, cloudRpc } from "@/lib/build/appCloud";
import { createAdminClient } from "@/lib/supabase/admin";
import { recoverRenewalCheckouts, recoverUnpaidRenewalHolds } from "@/lib/payments/renewalPaymentRecovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function reconcileGeneration() {
  const cloud = appCloud();
  const { data, error } = await cloud.from("ndjc_generation_reservations")
    .select("request_id,store_id").is("completed_at", null)
    .lt("created_at", new Date(Date.now() - 3600000).toISOString()).limit(50);
  if (error) throw new Error(error.message);
  for (const row of data || []) {
    if (row.store_id) {
      const { data: builds, error: buildError } = await createAdminClient().from("builds")
        .select("id").eq("store_id", row.store_id).eq("status", "success").limit(1);
      if (buildError) throw new Error(buildError.message);
      if (builds?.length) {
        await cloudRpc("ndjc_activate_store", { p_store_id: row.store_id, p_request_id: row.request_id });
        continue;
      }
    }
    await cloudRpc("ndjc_abort_generation", { p_request_id: row.request_id, p_store_id: row.store_id });
  }
}

async function reconcileHolds() {
  await recoverRenewalCheckouts();
  await recoverUnpaidRenewalHolds();
  return 0;
}

async function cleanStore(storeId: string) {
  const cloud = appCloud();
  for (let batch = 0; batch < 20; batch++) {
    const objects = await cloudRpc("ndjc_cleanup_objects", { p_store_id: storeId }) as
      Array<{ bucket_id: string; object_name: string }>;
    if (!objects.length) {
      await cloudRpc("ndjc_finish_cleanup", { p_store_id: storeId });
      return true;
    }
    const groups = new Map<string, string[]>();
    for (const object of objects) {
      const names = groups.get(object.bucket_id) || [];
      names.push(object.object_name);
      groups.set(object.bucket_id, names);
    }
    for (const [bucket, names] of groups) {
      const { error } = await cloud.storage.from(bucket).remove(names);
      if (error) throw new Error(error.message);
    }
  }
  return false;
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim() || process.env.STRIPE_COMPENSATION_CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false }, { status: 401 });
  }
  try {
    const started = Date.now();
    await reconcileGeneration();
    const reconciliationFailures = await reconcileHolds();
    let cleaned = 0;
    let failures = 0;
    while (Date.now() - started < 45000) {
      const ids = await cloudRpc("ndjc_claim_cleanup", { p_limit: 10 }) as string[];
      if (!ids.length) break;
      let progress = 0;
      for (const id of ids) {
        if (Date.now() - started >= 45000) break;
        try {
          if (await cleanStore(id)) { cleaned++; progress++; }
        } catch (error) {
          failures++;
          console.error("Cloud store cleanup failed", id, error);
        }
      }
      if (!progress) break;
    }
    return Response.json({ ok: failures === 0 && reconciliationFailures === 0, cleaned, failures, reconciliationFailures },
      { status: failures || reconciliationFailures ? 503 : 200 });
  } catch (error) {
    console.error("Cloud lifecycle worker failed", error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
