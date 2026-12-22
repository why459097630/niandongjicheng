import { createClient } from "@/lib/supabase/server";
import { getWebCloudRenewalStore } from "@/lib/paypal/webCloudRenewalStatus";

const headers = { "Cache-Control": "no-store" };
export async function GET(request: Request) {
  try {
    const storeId = new URL(request.url).searchParams.get("storeId")?.trim() || "";
    if (!storeId || storeId.length > 200) return Response.json({ ok: false }, { status: 400, headers });
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return Response.json({ ok: false }, { status: 401, headers });
    const { data: build, error } = await supabase.from("builds").select("store_id")
      .eq("user_id", user.id).eq("store_id", storeId).eq("status", "success").limit(1).maybeSingle();
    if (error) throw new Error("Unable to verify store ownership.");
    if (!build) return Response.json({ ok: false }, { status: 403, headers });
    const store = await getWebCloudRenewalStore(storeId);
    if (!store) return Response.json({ ok: false }, { status: 404, headers });
    return Response.json({ ok: true, store }, { headers });
  } catch {
    return Response.json({ ok: false, error: "Unable to verify cloud service." }, { status: 503, headers });
  }
}
