import { createClient } from "@/lib/supabase/server";
import { readRenewalView } from "@/lib/payments/renewalCheckoutView";
import { getPayPalCurrency, getPayPalRenewAmountCents } from "@/lib/paypal/pricing";
import { getWebCloudRenewalStore } from "@/lib/paypal/webCloudRenewalStatus";
import { cancelCloudRenewalCheckout } from "@/lib/paypal/cancelCloudRenewalCheckout";
import { readCloudRenewalOrderStatus } from "@/lib/paypal/cloudRenewalOrderStatus";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";

const headers = { "Cache-Control": "no-store" };
const isOrderId = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

async function authorize(storeId: string) {
  if (!storeId || storeId.length > 200) throw new RenewalRequestError(400, "Invalid store ID.");
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw new RenewalRequestError(401, "Please sign in first.");
  const { data: build, error } = await supabase.from("builds").select("store_id")
    .eq("user_id", user.id).eq("store_id", storeId).eq("status", "success").limit(1).maybeSingle();
  if (error) throw new Error("Unable to verify store ownership.");
  if (!build) throw new RenewalRequestError(403, "Store not found.");
  const store = await getWebCloudRenewalStore(storeId);
  if (!store) throw new RenewalRequestError(404, "Store not found.");
  return { userId: user.id, store };
}

function failure(error: unknown) {
  if (error instanceof RenewalRequestError) return Response.json({ ok: false, error: error.message }, { status: error.status, headers });
  return Response.json({ ok: false, error: "Unable to verify cloud service." }, { status: 503, headers });
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const storeId = params.get("storeId")?.trim() || "";
    const { userId, store } = await authorize(storeId);
    const orderId = params.get("orderId");
    if (orderId !== null) {
      if (!isOrderId(orderId)) throw new RenewalRequestError(400, "Invalid order ID.");
      const status = await readCloudRenewalOrderStatus(orderId, storeId, userId, false);
      return Response.json({ ok: true, store, ...status, orderStatus: status.status,
        fulfilled: status.status === "processed" && status.checkoutState === "processed" }, { headers });
    }
    const periods = (["30d", "90d", "180d"] as const).map(id => ({
      id, days: Number(id.slice(0, -1)), amountCents: getPayPalRenewAmountCents(id),
    }));
    const renewal = await readRenewalView(storeId, userId, true);
    return Response.json({ ok: true, store, periods, currency: getPayPalCurrency(), renewal }, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
      return Response.json({ ok: false, error: "JSON required." }, { status: 415, headers });
    }
    const body = await request.json().catch(() => null);
    const storeId = typeof body?.storeId === "string" ? body.storeId.trim() : "";
    if (!["cancel", "status"].includes(body?.action) || !isOrderId(body?.orderId)) throw new RenewalRequestError(400, "Invalid renewal request.");
    const { userId } = await authorize(storeId);
    if (body.action === "status") {
      return Response.json({ ok: true, ...await readCloudRenewalOrderStatus(body.orderId, storeId, userId) }, { headers });
    }
    await cancelCloudRenewalCheckout(body.orderId, storeId, userId);
    return Response.json({ ok: true, status: "canceled", checkoutState: "closed_unpaid" }, { headers });
  } catch (error) { return failure(error); }
}
