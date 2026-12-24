import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { recoverPayments } from "@/lib/payments/recovery";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(request: NextRequest): boolean {
  const header = request.headers.get("authorization") || "";
  const secrets = [process.env.PAYMENT_WORKER_SECRET, process.env.CRON_SECRET,
    process.env.STRIPE_COMPENSATION_CRON_SECRET].map(value => value?.trim()).filter(Boolean);
  return secrets.some(secret => {
    const expected = Buffer.from("Bearer " + secret);
    const actual = Buffer.from(header);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  });
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, result: await recoverPayments() });
  } catch (error) {
    console.error("Payment recovery failed", error);
    return NextResponse.json({ ok: false, error: "Payment recovery failed." }, { status: 500 });
  }
}
