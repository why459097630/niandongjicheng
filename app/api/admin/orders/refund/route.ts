import { NextRequest, NextResponse } from "next/server";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { reconcileRefund, startRefund, resolvePayPalRenewalRefund } from "@/lib/payments/refundService";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const admin = await assertAdminAccess();
  if (!admin.ok) return NextResponse.json({ ok: false, error: admin.error }, { status: admin.status });
  try {
    const body = await request.json();
    const orderId = String(body?.orderId || "").trim();
    const action = String(body?.action || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) ||
        !["start", "reconcile", "resolve"].includes(action)) {
      return NextResponse.json({ ok: false, error: "订单或操作无效。" }, { status: 400 });
    }
    const result = action === "resolve"
      ? await resolvePayPalRenewalRefund(orderId, String(body?.refundId || "").trim(), body?.confirmedNoRefund === true)
      : action === "reconcile" ? await reconcileRefund(orderId) : await startRefund(orderId, String(body?.reason || ""));
    return NextResponse.json(result, { status: result.ok ? 200 : 409 });
  } catch {
    return NextResponse.json({ ok: false, error: "退款处理失败，请核对订单状态。" }, { status: 500 });
  }
}
