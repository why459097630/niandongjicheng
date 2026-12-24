import type { StripeOrderRecord } from "@/lib/stripe/orders";
import { getPayPalCurrency, getPayPalGenerateAmountCents, getPayPalRenewAmountCents } from "@/lib/paypal/pricing";

// Older unpaid checkouts have no stored quote. Keep their existing validation.
export function getPayPalOrderPrice(order: Pick<StripeOrderRecord, "price_id" | "amount_total" | "currency" | "order_kind" | "renew_id">) {
  if (order.price_id?.startsWith("paypal:") && Number.isSafeInteger(order.amount_total) &&
      Number(order.amount_total) > 0 && order.currency) {
    return { amountCents: Number(order.amount_total), currency: order.currency.toUpperCase() };
  }
  return {
    amountCents: order.order_kind === "generate_app" ? getPayPalGenerateAmountCents() : getPayPalRenewAmountCents(order.renew_id || ""),
    currency: getPayPalCurrency(),
  };
}
