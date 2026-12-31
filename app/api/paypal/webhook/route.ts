import { NextRequest, NextResponse } from "next/server";
import {
  getOrderBySessionId,
  markOrderPaidBySession,
  syncOrderCheckoutSnapshot,
} from "@/lib/stripe/orders";
import { processStripeOrderById } from "@/lib/stripe/compensation";
import {
  type PayPalWebhookEvent,
  verifyPayPalWebhook,
  getPayPalCapture, readPayPalPaidAt,
} from "@/lib/paypal/client";
import {
  getPayPalPriceMarker,
} from "@/lib/paypal/pricing";

import { recordLateRenewalCapture } from "@/lib/payments/renewalPaymentRecovery";
import { recordPayPalPaymentReversal } from "@/lib/payments/paymentReversal";
import { recordExternalPayPalRefund } from "@/lib/payments/externalRefund";
import { requireRenewalEnvironment } from "@/lib/paypal/renewalEnvironment";
import { getPayPalOrderPrice } from "@/lib/paypal/orderPrice";

export const runtime = "nodejs";

function readWebhookOrderId(event: PayPalWebhookEvent): string {
  return String(event.resource?.supplementary_data?.related_ids?.order_id || "").trim();
}

function readWebhookCaptureId(event: PayPalWebhookEvent): string {
  return String(event.resource?.id || "").trim();
}

function readWebhookAmountCents(event: PayPalWebhookEvent): {
  currency: string;
  amountCents: number;
} {
  const currency = String(event.resource?.amount?.currency_code || "").trim().toUpperCase();
  const amountValue = Number(event.resource?.amount?.value || "0");

  return {
    currency,
    amountCents: Math.round(amountValue * 100),
  };
}

export async function POST(request: NextRequest) {
  try {
    const event = (await request.json()) as PayPalWebhookEvent;

    const verified = await verifyPayPalWebhook({
      headers: request.headers,
      event,
    });

    if (!verified) {
      return NextResponse.json(
        {
          ok: false,
          error: "Invalid PayPal webhook signature.",
        },
        { status: 400 },
      );
    }

    const eventType = String(event.event_type || "").trim();

    if (eventType === "PAYMENT.CAPTURE.REVERSED") {
      await recordPayPalPaymentReversal(event);
      return NextResponse.json({ ok: true });
    }

    if (eventType === "PAYMENT.CAPTURE.REFUNDED") {
      const resource = event.resource as (typeof event.resource & {
        links?: Array<{ rel?: string; href?: string }>;
        supplementary_data?: { related_ids?: { order_id?: string; capture_id?: string } };
      });
      const up = resource?.links?.find(link => link.rel === "up")?.href || "";
      const captureId = resource?.supplementary_data?.related_ids?.capture_id ||
        /\/v2\/payments\/captures\/([A-Za-z0-9_-]+)(?:[?#]|$)/.exec(up)?.[1] || "";
      if (!captureId || !resource?.id) throw new Error("Refund capture reference missing.");
      await recordExternalPayPalRefund(captureId, resource.id);
      return NextResponse.json({ ok: true });
    }

    if (eventType !== "PAYMENT.CAPTURE.COMPLETED") {
      return NextResponse.json({ ok: true });
    }

    const paypalOrderId = readWebhookOrderId(event);
    const paypalCaptureId = readWebhookCaptureId(event);

    if (!paypalOrderId || !paypalCaptureId) {
      return NextResponse.json({ ok: true });
    }

    const order = await getOrderBySessionId(paypalOrderId);

    if (!order) {
      return NextResponse.json({ ok: true });
    }

    requireRenewalEnvironment(order);
    if (order.status === "processed" || (order.order_kind === "renew_cloud" &&
        ["refund_pending", "refunded", "payment_reversed"].includes(order.status))) {
      // A replayed capture must never re-open a refunded or reversed renewal.
      return NextResponse.json({ ok: true });
    }

    const amountSnapshot = readWebhookAmountCents(event);
    const price = getPayPalOrderPrice(order);
    const expectedCurrency = price.currency;
    const expectedAmountCents = price.amountCents;

    if (amountSnapshot.currency !== expectedCurrency.toUpperCase()) {
      throw new Error(
        `Unexpected PayPal webhook currency. expected=${expectedCurrency} actual=${amountSnapshot.currency}`,
      );
    }

    if (amountSnapshot.amountCents !== expectedAmountCents) {
      throw new Error(
        `Unexpected PayPal webhook amount. expected=${expectedAmountCents} actual=${amountSnapshot.amountCents}`,
      );
    }

    const nowIso = new Date().toISOString();
    let paidAt = nowIso;
    if (order.order_kind === "renew_cloud") {
      const capture = await getPayPalCapture(paypalCaptureId);
      const amount = Math.round(Number(capture.amount?.value) * 100);
      if (capture.status !== "COMPLETED" || amount !== expectedAmountCents ||
          capture.amount?.currency_code?.toUpperCase() !== expectedCurrency.toUpperCase()) {
        throw new Error("PayPal capture evidence mismatch.");
      }
      paidAt = readPayPalPaidAt(capture);
    }

    if (order.order_kind === "renew_cloud" && order.unpaid_closed_at) {
      await recordLateRenewalCapture(order.id, paypalCaptureId, paidAt);
      return NextResponse.json({ ok: true });
    }

    await syncOrderCheckoutSnapshot({
      orderId: order.id,
      stripeSessionId: paypalOrderId,
      stripePaymentIntentId: paypalCaptureId,
      amountSubtotal: amountSnapshot.amountCents,
      amountTotal: amountSnapshot.amountCents,
      currency: amountSnapshot.currency.toLowerCase(),
      priceId: getPayPalPriceMarker({
        kind: order.order_kind,
        renewId: order.renew_id,
      }),
      checkoutCompletedAt: nowIso,
      paidAt,
    });

    const paidOrder = await markOrderPaidBySession({
      stripeSessionId: paypalOrderId,
      stripePaymentIntentId: paypalCaptureId,
      stripeEventId: String(event.id || "").trim() || null,
      paidAt,
    });

    await processStripeOrderById(paidOrder.id, "initial");

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("NDJC PayPal webhook error", error);

    return NextResponse.json(
      {
        ok: false,
        error: "Failed to handle PayPal webhook.",
      },
      { status: 500 },
    );
  }
}