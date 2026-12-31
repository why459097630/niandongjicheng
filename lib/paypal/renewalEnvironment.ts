import { getPayPalMode } from "./client";
import type { StripeOrderRecord } from "@/lib/stripe/orders";

// Shared data remains readable across environments. Never send a known foreign
// renewal to the current provider credentials. Legacy provenance stays unknown.
export function matchesRenewalEnvironment(order: Pick<StripeOrderRecord, "order_kind" | "payment_environment">, mode = getPayPalMode()): boolean {
  return order.order_kind !== "renew_cloud" || !order.payment_environment || order.payment_environment === mode;
}
export function requireRenewalEnvironment(order: Pick<StripeOrderRecord, "order_kind" | "payment_environment">): void {
  if (!matchesRenewalEnvironment(order)) throw new Error("This renewal belongs to another PayPal environment.");
}
