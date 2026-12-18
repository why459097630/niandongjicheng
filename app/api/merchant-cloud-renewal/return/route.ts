import { completePayPalOrder } from "@/lib/paypal/completeOrder";

export const runtime = "nodejs";
function page(message: string) {
  // All messages are fixed strings, never request values.
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cloud renewal</title><body style="font:16px system-ui;background:#f4f5f5;color:#192020;padding:24px"><main style="max-width:420px;margin:12vh auto;background:white;padding:24px;border-radius:16px"><h1>Cloud renewal</h1><p>${message}</p><button type="button" onclick="window.close()" style="padding:12px 20px;border-radius:12px">Close payment tab</button><p>You can also close this tab and return to your merchant app.</p></main></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("canceled") === "1") return page("Payment was canceled. Return to your app to check the order.");
  const token = url.searchParams.get("token") || "";
  try {
    const result = await completePayPalOrder(token, "renew_cloud");
    return page(result.processed ? "Cloud renewal is complete." : "Payment is being processed. Check the order in your app.");
  } catch (error) {
    console.error("Cloud renewal return failed", error);
    return page("Unable to confirm payment here. Check the order in your app before paying again.");
  }
}
