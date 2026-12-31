import { appCloud } from "@/lib/build/appCloud";
import { attachStripeSessionToOrder, createRenewOrder } from "@/lib/stripe/orders";
import { createPayPalOrder, getPayPalApprovalUrl, getPayPalOrder, getPayPalMode } from "@/lib/paypal/client";
import { requireRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { getPayPalCurrency, getPayPalRenewAmountCents, getPayPalPriceMarker } from "@/lib/paypal/pricing";

export type CloudRenewId = "30d" | "90d" | "180d";
export function isCloudRenewId(value: unknown): value is CloudRenewId {
  return value === "30d" || value === "90d" || value === "180d";
}

export class RenewalRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function createCloudRenewalCheckout(input: {
  userId: string; storeId: string; renewId: CloudRenewId; returnUrl: string; cancelUrl: string; source: "web" | "pwa"; expectedAmount?: number; expectedCurrency?: string;
}) {
  const amountCents = getPayPalRenewAmountCents(input.renewId);
  const currency = getPayPalCurrency();
  if ((input.expectedAmount !== undefined && input.expectedAmount !== amountCents) ||
      (input.expectedCurrency !== undefined && input.expectedCurrency.toUpperCase() !== currency))
    throw new RenewalRequestError(409, "Prices changed. Review the renewal price before continuing.");
  const { data: profile, error: profileError } = await appCloud().from("store_pwa_profiles")
    .select("app_name").eq("store_id", input.storeId).maybeSingle();
  if (profileError) throw new Error("Unable to verify merchant name.");
  const reservation = await createRenewOrder({
    userId: input.userId, storeId: input.storeId, renewId: input.renewId,
    payload: { storeId: input.storeId, renewId: input.renewId },
    source: input.source, paymentEnvironment: getPayPalMode(), merchantName: typeof profile?.app_name === "string" ? profile.app_name.trim().slice(0, 200) : null,
    amountCents, currency, priceId: getPayPalPriceMarker({ kind: "renew_cloud", renewId: input.renewId }),
  });
  const order = reservation.order;
  if (reservation.decision === "busy" || !order) {
    throw new RenewalRequestError(409, "A renewal is already in progress. Finish or resolve the existing payment first.");
  }
  requireRenewalEnvironment(order);
  if (reservation.decision === "reuse") {
    if (!order.stripe_session_id) throw new RenewalRequestError(409, "The existing checkout is not ready.");
    const existing = await getPayPalOrder(order.stripe_session_id);
    const url = existing.links?.find(link => link.rel === "approve" || link.rel === "payer-action")?.href;
    if (!url || !["CREATED", "SAVED", "PAYER_ACTION_REQUIRED"].includes(existing.status)) {
      throw new RenewalRequestError(409, "The existing checkout is being completed or checked. Please check its status.");
    }
    return { orderId: order.id, paypalOrderId: existing.id, url };
  }
  const paypal = await createPayPalOrder({
    orderId: order.id, requestId: "n-" + order.id, customId: order.id, amountCents, currency,
    description: `Think It Done cloud renewal ${input.renewId}.`,
    returnUrl: input.returnUrl, cancelUrl: input.cancelUrl,
  });
  await attachStripeSessionToOrder(order.id, paypal.id);
  return { orderId: order.id, paypalOrderId: paypal.id, url: getPayPalApprovalUrl(paypal) };
}
