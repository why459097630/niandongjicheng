import { NextRequest, NextResponse } from "next/server";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";

export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    return NextResponse.json(await completePayPalOrder(
      String(body?.paypalOrderId || body?.token || "").trim(), String(body?.expectedKind || "").trim(),
    ));
  } catch (error) {
    console.error("NDJC PayPal capture order error", error);
    return NextResponse.json({ ok: false, error: error instanceof RenewalRequestError ? error.message : "Failed to capture PayPal order." },
      { status: error instanceof RenewalRequestError ? error.status : 500 });
  }
}
