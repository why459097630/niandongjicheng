import type { SupabaseClient } from "@supabase/supabase-js";
import { getBuildRecordByRunId } from "@/lib/build/storage";
import { getOrderByRunId } from "@/lib/stripe/orders";

// A missing or hidden local record must never fall through to remote build data.
export async function getBuildAccess(supabase: SupabaseClient, runId: string, userId: string, allowLegacyPaid = false) {
  const record = await getBuildRecordByRunId(supabase, runId);
  if (record) return { allowed: record.userId === userId, record: record.userId === userId ? record : null };
  if (allowLegacyPaid) {
    const order = await getOrderByRunId(runId);
    return { allowed: !!order && order.user_id === userId, record: null };
  }
  return { allowed: false, record: null };
}
