import { authorizeMerchantRenewal, checkMerchantRenewalReadiness } from "@/lib/paypal/merchantCloudRenewal";
import { createCloudRenewalCheckout, isCloudRenewId, RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";
import { getPayPalCurrency, getPayPalRenewAmountCents } from "@/lib/paypal/pricing";
import { matchesRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { getPayPalOrder } from "@/lib/paypal/client";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { getOrderById } from "@/lib/stripe/orders";
import { appCloud } from "@/lib/build/appCloud";

export const runtime = "nodejs";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Cache-Control": "no-store",
};
function json(body: unknown, status = 200) { return Response.json(body, { status, headers }); }
export function OPTIONS() { return new Response(null, { status: 204, headers }); }

export async function GET() {
  try {
    const ready = await checkMerchantRenewalReadiness();
    return json({ ok: ready }, ready ? 200 : 503);
  } catch {
    return json({ ok: false }, 503);
  }
}

export async function POST(request: Request) {
  try {
    const token = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "")?.[1]?.trim() || "";
    const body = await request.json().catch(() => null);
    const storeId = typeof body?.storeId === "string" ? body.storeId.trim() : "";
    if (!storeId || storeId.length > 200) throw new RenewalRequestError(400, "Invalid store ID.");
    const { userId, store } = await authorizeMerchantRenewal(token, storeId, body.action === "status" || body.action === "quote");
    if (body.action === "quote") {
      const periods = (["30d", "90d", "180d"] as const).map(id => ({
        id, days: Number(id.slice(0, -1)), amountCents: getPayPalRenewAmountCents(id),
      }));
      return json({ ok: true, store, periods, currency: getPayPalCurrency() });
    }
    if (body.action === "status") {
      if (typeof body.orderId !== "string" || !body.orderId) throw new RenewalRequestError(400, "Order ID required.");
      const order = await getOrderById(body.orderId);
      if (!order || order.order_kind !== "renew_cloud" || order.store_id !== storeId || order.user_id !== userId) {
        throw new RenewalRequestError(404, "Renewal order not found.");
      }
      if (order.status === "payment_reversed") return json({ ok: true, status: "manual_review_required", paymentReversed: true });
      if (order.status === "processed") {
        const { data: receipt, error } = await appCloud().from("cloud_renewal_applications")
          .select("reversed_at").eq("order_id", order.id).eq("store_id", storeId).maybeSingle();
        if (error) throw new Error("Unable to verify renewal.");
        return json({ ok: true, status: receipt && !receipt.reversed_at ? "processed" : "verification_pending" });
      }
      if (order.status === "checkout_created" && !matchesRenewalEnvironment(order)) {
        return json({ ok: true, status: order.capture_attempted_at ? "verification_pending" : "checkout_unavailable" });
      }
      if (order.status === "checkout_created" && order.stripe_session_id) {
        const paypal = await getPayPalOrder(order.stripe_session_id);
        if (paypal.status === "APPROVED" || paypal.status === "COMPLETED") {
          const result = await completePayPalOrder(order.stripe_session_id, "renew_cloud",
            paypal.status === "COMPLETED" ? paypal : undefined);
          if (result.processed) {
            const { data: receipt, error } = await appCloud().from("cloud_renewal_applications")
              .select("reversed_at").eq("order_id", order.id).eq("store_id", storeId).maybeSingle();
            if (error) throw new Error("Unable to verify renewal.");
            return json({ ok: true, status: receipt && !receipt.reversed_at ? "processed" : "verification_pending" });
          }
          return json({ ok: true, status: result.orderStatus });
        }
      }
      return json({ ok: true, status: order.status });
    }
    if (body.action !== "checkout" || !isCloudRenewId(body.renewId)) {
      throw new RenewalRequestError(400, "Invalid renewal request.");
    }
    const siteUrl = (process.env.CLOUD_RENEWAL_PUBLIC_WEB_URL || "https://niandongjicheng.vercel.app").trim().replace(/\/+$/, "");
    if (!siteUrl) throw new Error("SITE_URL is required.");
    const base = new URL(siteUrl);
    if (base.protocol !== "https:" && base.hostname !== "localhost") throw new Error("Invalid SITE_URL.");
    const callback = `${siteUrl}/api/merchant-cloud-renewal/return`;
    const checkout = await createCloudRenewalCheckout({
      userId, storeId, renewId: body.renewId, source: "pwa",
      expectedAmount: typeof body.expectedAmount === "string" ? Number(body.expectedAmount) : undefined,
      expectedCurrency: typeof body.expectedCurrency === "string" ? body.expectedCurrency : undefined, returnUrl: callback, cancelUrl: `${callback}?canceled=1`,
    });
    return json({ ok: true, orderId: checkout.orderId, url: checkout.url });
  } catch (error) {
    if (error instanceof RenewalRequestError) return json({ ok: false, error: error.message }, error.status);
    console.error("Merchant cloud renewal failed", error);
    return json({ ok: false, error: "Unable to complete cloud renewal. Please try again." }, 500);
  }
}
