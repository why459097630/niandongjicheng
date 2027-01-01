"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isPayPalApprovalUrl } from "@/lib/paypal/cloudRenewalDomain";

type Block = { orderId: string; renewId?: string | null; checkoutState: string } | null;
type Status = { checkoutState: string; approvalUrl?: string; renewId?: string | null };
type Verified = { orderId: string; status: Status };

async function requestStatus(storeId: string, orderId: string, action: "status" | "cancel") {
  const response = await fetch("/api/cloud-renewal-status", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ storeId, orderId, action }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) throw new Error(data?.error || "Unable to verify payment. Please try again.");
  return data as Status;
}

export function useWebCloudRenewalCheckout(storeId: string, block: Block, refreshKey: number, onChanged: () => void) {
  const orderId = block?.checkoutState === "checkout_created" ? block.orderId : "";
  const [verified, setVerified] = useState<Verified | null>(null);
  const [feedback, setFeedback] = useState<{ storeId: string; text: string; error: boolean } | null>(null);
  const [canceling, setCanceling] = useState(false);
  const operation = useRef(false);
  const notified = useRef("");

  useEffect(() => {
    if (!storeId || !orderId) return;
    const controller = new AbortController();
    let inFlight = false;
    const check = async () => {
      if (inFlight || operation.current || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const response = await fetch("/api/cloud-renewal-status", {
          method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal,
          body: JSON.stringify({ storeId, orderId, action: "status" }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.ok) throw new Error(data?.error || "Unable to verify payment. Please try again.");
        if (controller.signal.aborted || operation.current) return;
        setVerified({ orderId, status: data as Status });
        const notice = orderId + ":" + data.checkoutState;
        if (data.checkoutState === "checkout_created") notified.current = "";
        else if (notified.current !== notice) { notified.current = notice; onChanged(); }
      } catch (error) {
        if (!controller.signal.aborted) {
          setVerified(null);
          setFeedback({ storeId, text: error instanceof Error ? error.message : "Unable to verify payment.", error: true });
        }
      } finally { inFlight = false; }
    };
    void check();
    const interval = window.setInterval(() => void check(), 15000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    window.addEventListener("focus", onVisible);
    window.addEventListener("pageshow", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort(); window.clearInterval(interval);
      window.removeEventListener("focus", onVisible); window.removeEventListener("pageshow", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [storeId, orderId, refreshKey, onChanged]);

  const status = verified?.orderId === orderId ? verified.status : null;
  const url = status?.checkoutState === "checkout_created" && status.approvalUrl &&
    isPayPalApprovalUrl(status.approvalUrl) ? status.approvalUrl : null;
  const cancel = useCallback(async () => {
    if (!storeId || !orderId || !url || operation.current) return;
    operation.current = true; setCanceling(true); setFeedback(null);
    try {
      const result = await requestStatus(storeId, orderId, "cancel");
      if (result.checkoutState !== "closed_unpaid") throw new Error("Cancellation could not be confirmed. Refresh payment status.");
      setVerified(null);
      setFeedback({ storeId, text: "Checkout canceled.", error: false });
      onChanged();
    } catch (error) {
      setFeedback({ storeId, text: error instanceof Error ? error.message : "Unable to cancel order.", error: true });
      onChanged();
    } finally { operation.current = false; setCanceling(false); }
  }, [storeId, orderId, url, onChanged]);

  return { url, cancel, canceling, feedback: feedback?.storeId === storeId ? feedback : null,
    resume: () => { if (url && !operation.current) window.open(url, "_blank", "noopener,noreferrer"); } };
}
