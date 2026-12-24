import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrderBySessionId } from "@/lib/stripe/orders";
import { completePayPalOrder } from "@/lib/paypal/completeOrder";
import { RenewalRequestError } from "@/lib/paypal/cloudRenewalCheckout";

export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: "Please sign in with Google first." }, { status: 401 });
    const body = await request.json();
    const paypalOrderId = String(body?.paypalOrderId || body?.token || "").trim();
    if (!paypalOrderId) throw new RenewalRequestError(400, "PayPal order ID is required.");
    const order = await getOrderBySessionId(paypalOrderId);
    if (!order || order.user_id !== user.id) throw new RenewalRequestError(404, "PayPal order was not found.");
    return NextResponse.json(await completePayPalOrder(paypalOrderId, String(body?.expectedKind || "").trim()));
  } catch (error) {
    console.error("NDJC PayPal capture order error", error);
    return NextResponse.json({ ok: false, error: error instanceof RenewalRequestError ? error.message : "Failed to capture PayPal order." },
      { status: error instanceof RenewalRequestError ? error.status : 500 });
  }
}
