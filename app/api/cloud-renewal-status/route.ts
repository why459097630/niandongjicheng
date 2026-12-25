import { createClient } from "@/lib/supabase/server";
import { getOrderById } from "@/lib/stripe/orders";
import { appCloud } from "@/lib/build/appCloud";
import { getPayPalCurrency, getPayPalRenewAmountCents } from "@/lib/paypal/pricing";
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
    const orderId = new URL(request.url).searchParams.get("orderId");
    if (orderId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId))
        return Response.json({ ok: false }, { status: 400, headers });
      const order = await getOrderById(orderId);
      if (!order || order.user_id !== user.id || order.store_id !== storeId || order.order_kind !== "renew_cloud")
        return Response.json({ ok: false }, { status: 404, headers });
      const { data: receipt, error } = await appCloud().from("cloud_renewal_applications")
        .select("reversed_at").eq("order_id", orderId).eq("store_id", storeId).maybeSingle();
      if (error) throw new Error("Unable to verify renewal.");
      return Response.json({ ok: true, store, orderStatus: order.status,
        fulfilled: order.status === "processed" && Boolean(receipt && !receipt.reversed_at) }, { headers });
    }
    const periods = (["30d", "90d", "180d"] as const).map(id => ({
      id, days: Number(id.slice(0, -1)), amountCents: getPayPalRenewAmountCents(id),
    }));
    return Response.json({ ok: true, store, periods, currency: getPayPalCurrency() }, { headers });
  } catch {
    return Response.json({ ok: false, error: "Unable to verify cloud service." }, { status: 503, headers });
  }
}
