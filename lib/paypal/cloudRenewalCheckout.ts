import { attachStripeSessionToOrder, createRenewOrder } from "@/lib/stripe/orders";
import { createPayPalOrder, getPayPalApprovalUrl } from "@/lib/paypal/client";
import { getPayPalCurrency, getPayPalRenewAmountCents, getPayPalPriceMarker } from "@/lib/paypal/pricing";

export type CloudRenewId = "30d" | "90d" | "180d";
export function isCloudRenewId(value: unknown): value is CloudRenewId {
  return value === "30d" || value === "90d" || value === "180d";
}

export class RenewalRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function createCloudRenewalCheckout(input: {
  userId: string; storeId: string; renewId: CloudRenewId; returnUrl: string; cancelUrl: string;
}) {
  const amountCents = getPayPalRenewAmountCents(input.renewId);
  const currency = getPayPalCurrency();
  const order = await createRenewOrder({
    userId: input.userId, storeId: input.storeId, renewId: input.renewId,
    payload: { storeId: input.storeId, renewId: input.renewId },
    amountCents, currency, priceId: getPayPalPriceMarker({ kind: "renew_cloud", renewId: input.renewId }),
  });
  if (!order) throw new RenewalRequestError(409, "A renewal payment is already in progress. Please wait a minute.");
  const paypal = await createPayPalOrder({
    orderId: order.id, customId: order.id, amountCents, currency,
    description: `Think It Done cloud renewal ${input.renewId}.`,
    returnUrl: input.returnUrl, cancelUrl: input.cancelUrl,
  });
  await attachStripeSessionToOrder(order.id, paypal.id);
  return { orderId: order.id, paypalOrderId: paypal.id, url: getPayPalApprovalUrl(paypal) };
}
