"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWebCloudRenewalCheckout } from "@/lib/paypal/useWebCloudRenewalCheckout";
import SiteHeader from "@/components/layout/SiteHeader";
import { cloudDaysRemaining, estimateRenewalEnd, renewalAvailability } from "@/lib/paypal/cloudRenewalDomain";
import { ArrowLeft, ArrowRight, CheckCircle2, Info } from "lucide-react";

const RENEW_APP_NAME_STORAGE_KEY = "ndjc_renew_app_name";
const RENEW_STORE_ID_STORAGE_KEY = "ndjc_renew_store_id";
const RENEW_CLOUD_STATUS_STORAGE_KEY = "ndjc_renew_cloud_status";
const RENEW_CLOUD_EXPIRES_AT_STORAGE_KEY = "ndjc_renew_cloud_expires_at";

type RenewalQuote = { periods: Array<{ id: string; days: number; amountCents: number }>; currency: string; renewal?: { renewalFailed: boolean; blockingOrder: { orderId: string; checkoutState: string; renewId?: string | null } | null } };
type RenewalStore = { store_id: string; service_status: string; service_end_at: string | null; delete_at: string | null } & RenewalQuote;

function quoteMoney(cents: number, currency: string) {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100); }
  catch { return (cents / 100).toFixed(2) + " " + currency; }
}

async function fetchRenewalStore(storeId: string, signal?: AbortSignal): Promise<RenewalStore> {
  const response = await fetch("/api/cloud-renewal-status?storeId=" + encodeURIComponent(storeId), { cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok || !data?.ok || data.store?.store_id !== storeId) throw new Error("Status unavailable");
  if (!Array.isArray(data.periods) || !["30d","90d","180d"].every(id =>
    data.periods.some((p: { id: string; amountCents: number }) => p.id === id && Number.isSafeInteger(p.amountCents) && p.amountCents > 0)) ||
    typeof data.currency !== "string") throw new Error("Renewal quote unavailable");
  return { ...data.store, periods: data.periods, currency: data.currency, renewal: data.renewal };
}

type RenewCloudBuildItem = {
  appName?: string | null;
  storeId?: string | null;
  cloudStatus?: string | null;
  cloudExpiresAt?: string | null;
};

type RenewCloudBuildListResponse = {
  ok?: boolean;
  items?: RenewCloudBuildItem[];
  error?: string;
};

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export default function CloudRenewPage() {
const RENEW_OPTIONS = [
  { id: "30d", label: "30 days", days: 30 },
  { id: "90d", label: "90 days", days: 90 },
  { id: "180d", label: "180 days", days: 180 },
] as const;

  const [appName, setAppName] = useState("");
  const [storeId, setStoreId] = useState("");
  const [cloudStatus, setCloudStatus] = useState("");
  const [cloudExpiresAt, setCloudExpiresAt] = useState("");
  const [verifiedStore, setVerifiedStore] = useState<{ storeId: string; status: string; end: string | null; deletion: string | null } | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [quote, setQuote] = useState<{ storeId: string; value: RenewalQuote } | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [isPageReady, setIsPageReady] = useState(false);
  const [isHeaderCompact, setIsHeaderCompact] = useState(false);
  const [selectedRenewId, setSelectedRenewId] = useState<(typeof RENEW_OPTIONS)[number]["id"]>("180d");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingPayment, setIsVerifyingPayment] = useState(false);
  const [isRefreshingCloudStatus, setIsRefreshingCloudStatus] = useState(false);
  const [hasRenewSuccess, setHasRenewSuccess] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const paymentReturnHandledRef = useRef(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsHeaderCompact(window.scrollY > 24);
    };

    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });

    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

useEffect(() => {
  const params = new URLSearchParams(window.location.search);

  const nextAppName =
    params.get("appName") ||
    sessionStorage.getItem(RENEW_APP_NAME_STORAGE_KEY) ||
    "";

  const nextStoreId =
    params.get("storeId") ||
    sessionStorage.getItem(RENEW_STORE_ID_STORAGE_KEY) ||
    "";

  const nextCloudStatus =
    params.get("cloudStatus") ||
    sessionStorage.getItem(RENEW_CLOUD_STATUS_STORAGE_KEY) ||
    "";

  const nextCloudExpiresAt =
    params.get("cloudExpiresAt") ||
    sessionStorage.getItem(RENEW_CLOUD_EXPIRES_AT_STORAGE_KEY) ||
    "";

  const nextRenewId = params.get("renewId");
  if (nextRenewId === "30d" || nextRenewId === "90d" || nextRenewId === "180d") {
    setSelectedRenewId(nextRenewId);
  }

  setHasRenewSuccess(false);
  setAppName(nextAppName);
  setStoreId(nextStoreId);
  setCloudStatus(nextCloudStatus);
  setCloudExpiresAt(nextCloudExpiresAt);
  setIsPageReady(true);
}, []);

useEffect(() => {
  if (!isPageReady || !storeId) return;
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get("orderId");
  if (params.get("renewed") !== "1" || !orderId) return;
  const controller = new AbortController();
  void fetch("/api/cloud-renewal-status?storeId=" + encodeURIComponent(storeId) + "&orderId=" +
    encodeURIComponent(orderId), { cache: "no-store", signal: controller.signal })
    .then(async response => { const data = await response.json(); if (response.ok && data.fulfilled) setHasRenewSuccess(true); })
    .catch(() => {});
  return () => controller.abort();
}, [isPageReady, storeId]);

useEffect(() => {
  if (!isPageReady || !storeId) return;
  const controller = new AbortController();
  setVerifiedStore(previous => previous?.storeId === storeId ? previous : null);
  void (async () => {
    try {
      const store = await fetchRenewalStore(storeId, controller.signal);
      if (controller.signal.aborted) return;
      setStatusError(false);
      setVerifiedStore({ storeId, status: store.service_status, end: store.service_end_at, deletion: store.delete_at });
      setQuote({ storeId, value: store });
      const availability = renewalAvailability(store.service_status, store.service_end_at, store.delete_at, Date.now());
      setCloudStatus(availability === "unavailable" ? "deleted" : availability === "payment" && store.service_end_at ? "read_only" : store.service_status);
      setCloudExpiresAt(store.service_end_at || "");
    } catch {
      if (!controller.signal.aborted) setStatusError(true);
    }
  })();
  const onFocus = () => setStatusAttempt(n => n + 1);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", onFocus);
  return () => { controller.abort(); window.removeEventListener("focus", onFocus); window.removeEventListener("pageshow", onFocus); };
}, [isPageReady, storeId, statusAttempt, hasRenewSuccess]);

useEffect(() => {
  if (!isPageReady) return;

  const params = new URLSearchParams(window.location.search);
  const stripeSuccess = params.get("stripeSuccess");
  const sessionId = params.get("session_id") || "";
  const paypalSuccess = params.get("paypalSuccess");
  const paypalOrderId = params.get("token") || "";
  const paypalRenewId = params.get("renewId") || "";

  if (paymentReturnHandledRef.current) {
    return;
  }

  if (paypalSuccess !== "1" && stripeSuccess !== "1") {
    return;
  }

  paymentReturnHandledRef.current = true;

  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;

  const wait = (delayMs: number) =>
    new Promise((resolve) => {
      window.setTimeout(resolve, delayMs);
    });

  const refreshLatestCloudStatus = async (input: {
    finalStoreId: string;
    previousCloudExpiresAt: string;
  }) => {
    if (!input.finalStoreId) return;

    setIsRefreshingCloudStatus(true);

    const previousExpiryMs = input.previousCloudExpiresAt
      ? new Date(input.previousCloudExpiresAt).getTime()
      : Number.NaN;

    const retryDelays = [0, 800, 1600];

    try {
      for (let attemptIndex = 0; attemptIndex < retryDelays.length; attemptIndex += 1) {
        const delayMs = retryDelays[attemptIndex];

        if (delayMs > 0) {
          await wait(delayMs);
        }

        if (cancelled) return;

        const response = await fetch(`/api/build-list?renewRefresh=${Date.now()}`, {
          cache: "no-store",
        });

        const data = (await response.json().catch(() => null)) as RenewCloudBuildListResponse | null;

        if (cancelled) return;

        if (!response.ok || !data?.ok || !Array.isArray(data.items)) {
          if (attemptIndex === retryDelays.length - 1) {
            throw new Error(data?.error || "Failed to refresh latest cloud status.");
          }

          continue;
        }

        const latestItem = data.items.find((item) => item.storeId === input.finalStoreId);

        if (!latestItem) {
          if (attemptIndex === retryDelays.length - 1) {
            throw new Error("Renewed customer hub was not found in your history.");
          }

          continue;
        }

        const nextCloudExpiresAt =
          typeof latestItem.cloudExpiresAt === "string" && latestItem.cloudExpiresAt.trim()
            ? latestItem.cloudExpiresAt.trim()
            : "";

        const nextExpiryMs = nextCloudExpiresAt ? new Date(nextCloudExpiresAt).getTime() : Number.NaN;

        if (typeof latestItem.appName === "string" && latestItem.appName.trim()) {
          setAppName(latestItem.appName.trim());
          sessionStorage.setItem(RENEW_APP_NAME_STORAGE_KEY, latestItem.appName.trim());
        }

        if (typeof latestItem.storeId === "string" && latestItem.storeId.trim()) {
          setStoreId(latestItem.storeId.trim());
          sessionStorage.setItem(RENEW_STORE_ID_STORAGE_KEY, latestItem.storeId.trim());
        }

        if (typeof latestItem.cloudStatus === "string" && latestItem.cloudStatus.trim()) {
          setCloudStatus(latestItem.cloudStatus.trim());
          sessionStorage.setItem(RENEW_CLOUD_STATUS_STORAGE_KEY, latestItem.cloudStatus.trim());
        }

        if (nextCloudExpiresAt) {
          setCloudExpiresAt(nextCloudExpiresAt);
          sessionStorage.setItem(RENEW_CLOUD_EXPIRES_AT_STORAGE_KEY, nextCloudExpiresAt);
        }

        const hasNewerExpiry =
          Number.isFinite(previousExpiryMs) &&
          Number.isFinite(nextExpiryMs) &&
          nextExpiryMs > previousExpiryMs;

        if (hasNewerExpiry || attemptIndex === retryDelays.length - 1 || !Number.isFinite(previousExpiryMs)) {
          return;
        }
      }
    } finally {
      if (!cancelled) {
        setIsRefreshingCloudStatus(false);
      }
    }
  };

  const markRenewalSuccessOnCurrentPage = async (input: {
    finalStoreId: string;
    finalRenewId: (typeof RENEW_OPTIONS)[number]["id"];
    orderId?: string;
  }) => {
    if (!input.finalStoreId) {
      throw new Error("Missing renewed cloud store ID.");
    }

    const previousCloudExpiresAt = cloudExpiresAt;

    setSelectedRenewId(input.finalRenewId);
    sessionStorage.setItem(RENEW_STORE_ID_STORAGE_KEY, input.finalStoreId);

    const successUrl = new URL(window.location.href);
    successUrl.search = new URLSearchParams({
      storeId: input.finalStoreId,
      renewId: input.finalRenewId,
      renewed: "1",
      ...(input.orderId ? { orderId: input.orderId } : {}),
    }).toString();

    window.history.replaceState(null, "", successUrl.toString());
    setHasRenewSuccess(true);

    await refreshLatestCloudStatus({
      finalStoreId: input.finalStoreId,
      previousCloudExpiresAt,
    });
  };

  if (paypalSuccess === "1") {
    if (!paypalOrderId) {
      setSubmitError("Missing PayPal order token in return URL.");
      setIsVerifyingPayment(false);
      setIsRefreshingCloudStatus(false);
      return;
    }

    const capturePayPalRenewal = async () => {
      try {
        setIsVerifyingPayment(true);
        setSubmitError("");

        const response = await fetch("/api/paypal/capture-order", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            paypalOrderId,
            expectedKind: "renew_cloud",
          }),
        });

        const data = await response.json().catch(() => null);

        if (cancelled) return;

        if (!response.ok || !data?.ok) {
          throw new Error(data?.error || "Failed to capture PayPal renewal payment.");
        }

        if (!data.processed) {
          throw new Error(data.orderStatus === "manual_review_required"
            ? "Payment requires review. Please contact support."
            : "Payment is being processed. Please refresh this page shortly.");
        }

        const finalStoreId =
          typeof data?.storeId === "string" && data.storeId.trim()
            ? data.storeId.trim()
            : storeId;

        const finalRenewId =
          data?.renewId === "30d" ||
          data?.renewId === "90d" ||
          data?.renewId === "180d"
            ? data.renewId
            : paypalRenewId === "30d" ||
                paypalRenewId === "90d" ||
                paypalRenewId === "180d"
              ? paypalRenewId
              : selectedRenewId;

        const verify = await fetch("/api/cloud-renewal-status?storeId=" + encodeURIComponent(finalStoreId) +
          "&orderId=" + encodeURIComponent(String(data.orderId || "")), { cache: "no-store" });
        const verified = await verify.json().catch(() => null);
        if (!verify.ok || !verified?.fulfilled) throw new Error("Payment received. Cloud renewal is awaiting verification. Contact support before paying again.");
        await markRenewalSuccessOnCurrentPage({
          finalStoreId,
          finalRenewId,
          orderId: data.orderId,
        });
      } catch (error) {
        if (!cancelled) {
          setSubmitError(error instanceof Error ? error.message : "Failed to renew cloud access.");
        }
      } finally {
        if (!cancelled) {
          setIsVerifyingPayment(false);
          setIsRefreshingCloudStatus(false);
          setStatusAttempt(n => n + 1);
        }
      }
    };

    void capturePayPalRenewal();

    return () => {
      cancelled = true;
    };
  }

  if (!sessionId) {
    setSubmitError("Missing Stripe session_id in return URL.");
    setIsVerifyingPayment(false);
    setIsRefreshingCloudStatus(false);
    return;
  }

  const scheduleNextPoll = (delayMs: number) => {
    if (cancelled) return;

    timer = setTimeout(() => {
      void pollRenewStatus();
    }, delayMs);
  };

  const pollRenewStatus = async () => {
    if (inFlight || cancelled) {
      return;
    }

    inFlight = true;

    try {
      setIsVerifyingPayment(true);
      setSubmitError("");

      const response = await fetch("/api/stripe/verify-renew-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sessionId,
        }),
      });

      const data = await response.json();

      if (cancelled) return;

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || "Failed to check cloud renewal payment.");
      }

      if (typeof data?.storeId === "string" && data.storeId.trim()) {
        setStoreId(data.storeId.trim());
      }

      if (
        data?.renewId === "30d" ||
        data?.renewId === "90d" ||
        data?.renewId === "180d"
      ) {
        setSelectedRenewId(data.renewId);
      }

      if (data.processed) {
        const finalStoreId =
          typeof data?.storeId === "string" && data.storeId.trim()
            ? data.storeId.trim()
            : storeId;

        const finalRenewId =
          data?.renewId === "30d" ||
          data?.renewId === "90d" ||
          data?.renewId === "180d"
            ? data.renewId
            : selectedRenewId;

        await markRenewalSuccessOnCurrentPage({
          finalStoreId,
          finalRenewId,
        });
        return;
      }

      if (data.status === "rate_limited") {
        const retryAfterMs =
          typeof data?.retryAfterMs === "number" && data.retryAfterMs > 0
            ? data.retryAfterMs
            : 1500;

        scheduleNextPoll(retryAfterMs);
        return;
      }

      scheduleNextPoll(2000);
    } catch (error) {
      if (!cancelled) {
        setSubmitError(error instanceof Error ? error.message : "Failed to renew cloud access.");
      }
    } finally {
      inFlight = false;

      if (!cancelled) {
        setIsVerifyingPayment(false);
        setIsRefreshingCloudStatus(false);
      }
    }
  };

  void pollRenewStatus();

  return () => {
    cancelled = true;
    if (timer) {
      clearTimeout(timer);
    }
  };
}, [isPageReady]);

  const selectedRenewOption =
    RENEW_OPTIONS.find((option) => option.id === selectedRenewId) ?? RENEW_OPTIONS[0];
  const renewDays = selectedRenewOption.days;
  const currentQuote = quote?.storeId === storeId ? quote.value : null;
  const blockingOrder = currentQuote?.renewal?.blockingOrder || null;
  const renewalBlocked = Boolean(blockingOrder);
  const pendingCheckout = blockingOrder?.checkoutState === "checkout_created";
  const refreshCheckout = useCallback(() => setStatusAttempt(n => n + 1), []);
  const checkout = useWebCloudRenewalCheckout(storeId, blockingOrder, statusAttempt, refreshCheckout);
  useEffect(() => {
    const id = blockingOrder?.renewId;
    if (pendingCheckout && (id === "30d" || id === "90d" || id === "180d")) setSelectedRenewId(id);
  }, [pendingCheckout, blockingOrder?.renewId]);
  const renewalFailed = Boolean(currentQuote?.renewal?.renewalFailed);
  const selectedPrice = currentQuote?.periods.find(p => p.id === selectedRenewId)?.amountCents;
  const renewPrice = selectedPrice && currentQuote ? quoteMoney(selectedPrice, currentQuote.currency) : "—";
  const now = Date.now();
  const verified = verifiedStore?.storeId === storeId ? verifiedStore : null;
  const availability = renewalAvailability(verified?.status, verified?.end, verified?.deletion, now);
  const isRenewalFromCurrentExpiry = availability === "scheduled";
  const renewalBaseLabel = "Renewal start";
  const renewalStart = isRenewalFromCurrentExpiry && verified?.end ? formatTime(verified.end) : "Upon payment confirmation";
  const nextExpiry = verified && (availability === "scheduled" || availability === "payment")
    ? estimateRenewalEnd(verified.end, renewDays, now) : "";
  const daysUntilExpiry = cloudDaysRemaining(cloudExpiresAt, now);
  const expiryCountdownLabel =
    daysUntilExpiry === null
      ? null
      : daysUntilExpiry === 0
        ? "Expired"
        : `${daysUntilExpiry} day${daysUntilExpiry === 1 ? "" : "s"} left`;

  const isWaitingForLatestCloudStatus = hasRenewSuccess && isRefreshingCloudStatus;

  const statusBadgeLabel =
    cloudStatus === "active"
      ? "Cloud Active"
      : cloudStatus === "read_only"
        ? "Cloud Read-only"
        : cloudStatus === "deleted"
          ? "Cloud Deleted"
          : "Cloud Status Unknown";

  const cloudStatusLine =
    cloudStatus === "active"
      ? `Cloud Active · Expires ${formatTime(cloudExpiresAt)}`
      : cloudStatus === "read_only"
        ? `Cloud Read-only · Expires ${formatTime(cloudExpiresAt)}`
        : cloudStatus === "deleted"
          ? `Cloud Deleted · Last known expiry ${formatTime(cloudExpiresAt)}`
          : cloudExpiresAt
            ? `Cloud Status Unknown · ${formatTime(cloudExpiresAt)}`
            : "Cloud status is unavailable";

  const statusBadgeClassName =
    cloudStatus === "active"
      ? "border-sky-200/80 bg-sky-50/90 text-sky-700 shadow-[0_10px_24px_rgba(14,165,233,0.08)]"
      : cloudStatus === "read_only"
        ? "border-amber-200/80 bg-amber-50/90 text-amber-700 shadow-[0_10px_24px_rgba(245,158,11,0.08)]"
        : cloudStatus === "deleted"
          ? "border-red-200/80 bg-red-50/90 text-red-600 shadow-[0_10px_24px_rgba(239,68,68,0.08)]"
          : "border-slate-200/80 bg-slate-50/90 text-slate-600 shadow-[0_10px_24px_rgba(148,163,184,0.08)]";

    const cloudStatusCardClassName =
    cloudStatus === "active"
      ? "rounded-[22px] border border-emerald-200/80 bg-[linear-gradient(180deg,rgba(236,253,245,0.92),rgba(255,255,255,0.96))] px-4 py-4 shadow-[0_10px_26px_rgba(16,185,129,0.06),0_0_26px_rgba(16,185,129,0.10)]"
      : cloudStatus === "read_only"
        ? "rounded-[22px] border border-amber-200/80 bg-[linear-gradient(180deg,rgba(255,251,235,0.92),rgba(255,255,255,0.96))] px-4 py-4 shadow-[0_10px_26px_rgba(245,158,11,0.06),0_0_26px_rgba(245,158,11,0.10)]"
        : cloudStatus === "deleted"
          ? "rounded-[22px] border border-red-200/80 bg-[linear-gradient(180deg,rgba(254,242,242,0.92),rgba(255,255,255,0.96))] px-4 py-4 shadow-[0_10px_26px_rgba(239,68,68,0.06),0_0_26px_rgba(248,113,113,0.10)]"
          : "rounded-[22px] border border-slate-200/80 bg-[linear-gradient(180deg,rgba(248,250,252,0.92),rgba(255,255,255,0.96))] px-4 py-4 shadow-[0_10px_26px_rgba(148,163,184,0.06),0_0_26px_rgba(148,163,184,0.10)]";

  const cloudStatusHintLabel =
    cloudStatus === "active"
      ? "Active"
      : cloudStatus === "read_only"
        ? "Read-only"
        : cloudStatus === "deleted"
          ? "Deleted"
          : "Unknown";

  const canRenewCloud = isPageReady && !statusError && Boolean(verified) && Boolean(currentQuote && selectedPrice) && Boolean(storeId) && (availability === "scheduled" || availability === "payment");
  const showRenewOptions = !isPageReady || (Boolean(storeId) && (availability !== "unavailable" || renewalBlocked));
  const cachedExpiryMs = cloudExpiresAt ? Date.parse(cloudExpiresAt) : NaN;
  const hasCachedPreview = !verified && (cloudStatus === "active" || cloudStatus === "read_only") && Number.isFinite(cachedExpiryMs);
  const previewStart = canRenewCloud ? renewalStart : hasCachedPreview
    ? cachedExpiryMs > now ? formatTime(cloudExpiresAt) : "Upon payment confirmation"
    : "Pending verification";
  const previewExpiry = canRenewCloud ? nextExpiry : hasCachedPreview
    ? estimateRenewalEnd(cloudExpiresAt, renewDays, now) : "";

  return (
    <main className="relative min-h-screen bg-[#f8fafc] text-[#0f172a]">
      <div className="fixed inset-0 -z-10 bg-[linear-gradient(135deg,#ffffff_0%,#f1f5f9_48%,#d7dde8_100%),radial-gradient(circle_at_top,rgba(99,102,241,0.18),transparent_38%)]" />
      <SiteHeader compact={isHeaderCompact} navItems={[]} nextPath="/" />

      <section className="relative z-10 mx-auto max-w-5xl px-4 pb-16 pt-10 sm:px-6 md:pb-20 md:pt-16">
        <div className="mb-8 text-left sm:text-center md:mb-10">
          <h1 className="text-[34px] font-extrabold leading-[1.04] tracking-[-0.05em] sm:text-5xl md:text-6xl">Renew cloud service</h1>
          <p className="mt-4 text-sm leading-7 text-[#64748b] md:text-base">
            Extend cloud service to keep bookings, chats, updates, and push notifications active.
          </p>
        </div>

        <div className="grid gap-6 md:gap-8 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-12">
          <section className="relative space-y-6">
            <div className="space-y-6">
              <div>
                <div className="mb-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                  Customer hub info
                </div>

                <div className="relative overflow-hidden rounded-[24px] border border-slate-200/70 bg-[linear-gradient(135deg,rgba(255,255,255,0.92),rgba(248,250,252,0.84)_42%,rgba(239,246,255,0.72)_100%)] px-4 py-5 shadow-[0_24px_70px_rgba(15,23,42,0.08),0_0_46px_rgba(99,102,241,0.10)] backdrop-blur-xl md:rounded-[28px] md:px-6 md:py-6">
                  <div className="pointer-events-none absolute -left-16 -top-20 h-48 w-48 rounded-full bg-sky-200/28 blur-3xl" />
                  <div className="pointer-events-none absolute -right-20 top-10 h-52 w-52 rounded-full bg-fuchsia-200/20 blur-3xl" />
                  <div className="pointer-events-none absolute bottom-0 left-1/2 h-28 w-72 -translate-x-1/2 rounded-full bg-emerald-100/24 blur-3xl" />
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 104 72"
                    className="pointer-events-none absolute right-6 top-5 hidden h-24 w-28 text-sky-100/70 sm:block"
                    fill="none"
                  >
                    <path
                      d="M29.5 57H75.5C87.5 57 96 48.8 96 38.5C96 28.2 87.6 20 76.8 20C72.7 9.8 62.6 4 50.8 4C36.7 4 25.2 14.1 23.8 27.7C15.1 28.5 8 35.2 8 43.3C8 51.1 14.2 57 22.6 57H29.5Z"
                      stroke="currentColor"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>

                  <div className="relative z-10 flex flex-wrap items-start justify-between gap-4 sm:pr-24">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
                        Customer hub
                      </div>
                      <div className="mt-2 break-words text-[24px] font-bold leading-[1.08] tracking-[-0.04em] text-[#0f172a] md:text-[28px] md:leading-none">
                        {appName || (isPageReady ? "—" : "Loading…")}
                      </div>
                    </div>
                  </div>

                  <div className="relative z-10 mt-5">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                      Store ID
                    </div>
                    <div className="mt-1 break-all text-sm font-semibold text-sky-700">
                      {storeId || (isPageReady ? "—" : "Loading…")}
                    </div>
                    <div className="mt-2 text-[13px] leading-6 text-slate-500">
                      This renewal applies only to this customer hub.
                    </div>
                  </div>

                  <div className="relative z-10 my-6 h-px bg-slate-200/70" />

                  <div className="relative z-10">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                      Current cloud service
                    </div>

                    <div className="mt-3">
                      {hasRenewSuccess ? (
                        <div className="mb-3 inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-700 shadow-[0_10px_24px_rgba(16,185,129,0.08)]">
                          Cloud renewed successfully
                        </div>
                      ) : null}

                      {isWaitingForLatestCloudStatus ? (
                        <div className="text-[24px] font-extrabold leading-[1.08] tracking-[-0.05em] text-[#0f172a] md:text-[30px] md:leading-none">
                          Updating latest expiry...
                        </div>
                      ) : expiryCountdownLabel && cloudStatus !== "deleted" ? (
                        <div className="text-[24px] font-extrabold leading-[1.08] tracking-[-0.05em] text-[#0f172a] md:text-[30px] md:leading-none">
                          {cloudStatus === "active" ? expiryCountdownLabel : `⚠ ${expiryCountdownLabel}`}
                        </div>
                      ) : (
                        <div className="text-[24px] font-extrabold leading-[1.08] tracking-[-0.05em] text-[#0f172a] md:text-[30px] md:leading-none">
                          Status pending
                        </div>
                      )}

                      {isWaitingForLatestCloudStatus ? (
                        <div className="mt-4 text-sm leading-6 text-slate-500">
                          Waiting for the latest cloud expiry from the server.
                        </div>
                      ) : (
                        <div className="mt-4 flex flex-wrap items-center gap-2">
                          <div className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] ${statusBadgeClassName}`}>
                            {cloudStatusHintLabel}
                          </div>
                          <div className="text-sm leading-6 text-slate-500">
                            {cloudStatusLine}
                          </div>
                        </div>
                      )}

                      <div className="mt-3 text-[13px] leading-6 text-slate-600">
                        {isWaitingForLatestCloudStatus
                          ? "Refreshing the latest cloud service status..."
                          : hasRenewSuccess
                            ? "Your latest cloud expiry has been updated."
                            : isRenewalFromCurrentExpiry
                              ? "Renewal extends this cloud service from the current expiry date."
                              : "Renewal starts when payment is confirmed."}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-5">
                {showRenewOptions && <div className="order-2 md:order-1">
                  <div className="mb-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                    After this renewal
                  </div>
                  <div className="relative overflow-hidden rounded-[24px] border border-fuchsia-100/90 bg-[linear-gradient(135deg,rgba(255,255,255,0.94),rgba(253,244,255,0.74)_46%,rgba(255,241,242,0.58)_100%)] px-4 py-4 text-sm text-fuchsia-700 shadow-[0_24px_70px_rgba(217,70,239,0.10),0_0_42px_rgba(244,114,182,0.12)] backdrop-blur-xl md:rounded-[28px] md:px-6 md:py-5">
                    <div className="pointer-events-none absolute -right-16 -top-16 h-44 w-44 rounded-full bg-fuchsia-200/24 blur-3xl" />
                    <div className="pointer-events-none absolute -left-16 bottom-0 h-40 w-40 rounded-full bg-rose-100/28 blur-3xl" />

                    <div className="relative z-10 text-[13px] text-slate-500">
                      Cloud service extended
                    </div>

                    <div className="relative z-10 mt-5 grid gap-4 sm:grid-cols-[minmax(0,1fr)_72px_minmax(0,1fr)] sm:items-center">
                      <div className="text-center">
                        <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                          {renewalBaseLabel}
                        </div>
                        <div className="mt-2 text-[15px] font-semibold tracking-tight text-[#0f172a]">
                          {isWaitingForLatestCloudStatus ? "Updating..." : previewStart}
                        </div>
                      </div>

                      <div className="flex items-center justify-center">
                        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-fuchsia-200/80 bg-[linear-gradient(135deg,rgba(255,255,255,0.92)_0%,rgba(252,231,243,0.96)_100%)] shadow-[0_12px_30px_rgba(217,70,239,0.14)]">
                          <ArrowRight className="h-5 w-5 rotate-90 text-fuchsia-500 sm:rotate-0" />
                        </div>
                      </div>

                      <div className="text-center">
                        <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-fuchsia-500">
                          Estimated new expiry
                        </div>
                        <div className="mt-2 text-[15px] font-semibold tracking-tight text-fuchsia-700">
                          {isWaitingForLatestCloudStatus
                            ? "Updating..."
                            : previewExpiry
                              ? formatTime(previewExpiry)
                              : "Pending verification"}
                        </div>
                      </div>
                    </div>

                    <div className="relative z-10 mt-4 h-px bg-fuchsia-100/80" />

                    <div className="relative z-10 mt-3 text-[13px] leading-6 text-slate-500">
                      {isWaitingForLatestCloudStatus
                        ? "The latest expiry is being refreshed after this renewal."
                        : !canRenewCloud
                          ? "Preview only. Cloud status must be verified before payment."
                          : isRenewalFromCurrentExpiry
                            ? "Your cloud service will be extended from the current expiry date."
                            : "The final expiry is confirmed after payment."}
                    </div>
                  </div>
                </div>}

                {showRenewOptions && <div className="order-1 md:order-2">
                  <div className="mb-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                    What stays active
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                    <div className="flex items-center gap-2 rounded-[18px] border border-slate-200/70 bg-white/80 px-3 py-3 shadow-[0_12px_28px_rgba(15,23,42,0.04)] backdrop-blur-xl md:gap-3 md:rounded-[22px] md:px-4 md:py-4">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      <div>
                        <div className="text-sm font-semibold text-[#0f172a]">Bookings</div>
                        <div className="mt-0.5 text-xs leading-5 text-slate-500">Booking requests stay active.</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 rounded-[18px] border border-slate-200/70 bg-white/80 px-3 py-3 shadow-[0_12px_28px_rgba(15,23,42,0.04)] backdrop-blur-xl md:gap-3 md:rounded-[22px] md:px-4 md:py-4">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      <div>
                        <div className="text-sm font-semibold text-[#0f172a]">Chats</div>
                        <div className="mt-0.5 text-xs leading-5 text-slate-500">Customer conversations stay active.</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 rounded-[18px] border border-slate-200/70 bg-white/80 px-3 py-3 shadow-[0_12px_28px_rgba(15,23,42,0.04)] backdrop-blur-xl md:gap-3 md:rounded-[22px] md:px-4 md:py-4">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      <div>
                        <div className="text-sm font-semibold text-[#0f172a]">Updates</div>
                        <div className="mt-0.5 text-xs leading-5 text-slate-500">Content updates stay available.</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 rounded-[18px] border border-slate-200/70 bg-white/80 px-3 py-3 shadow-[0_12px_28px_rgba(15,23,42,0.04)] backdrop-blur-xl md:gap-3 md:rounded-[22px] md:px-4 md:py-4">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      <div>
                        <div className="text-sm font-semibold text-[#0f172a]">Push notifications</div>
                        <div className="mt-0.5 text-xs leading-5 text-slate-500">Push notifications stay active.</div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-start gap-2 text-[12px] leading-5 text-slate-400">
                    <div className="relative group shrink-0">
                      <div className="flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-slate-600">
                        <Info className="h-3 w-3" />
                      </div>
                      <div className="pointer-events-none absolute left-6 top-0 z-10 w-[260px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] text-slate-600 shadow-lg opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                        Cloud stores customer hub data such as bookings, chats, updates, items, and interactions.
                        <br />
                        Without active cloud service, new bookings, chats, updates, and push notifications are disabled.
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div>Cloud data stays available while the service is active.</div>
                      <div>Renewal extends the current cloud service for this customer hub.</div>
                    </div>
                  </div>
                </div>}
              </div>

            {submitError ? (
              <div className="mt-4 break-words rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-6 text-red-600">
                <div>{submitError}</div>
                <div className="mt-2 text-xs leading-5 text-red-500">
                  If this is a billing or renewal issue, contact{" "}
                  <a className="font-semibold underline underline-offset-4" href="mailto:support@thinkitdoneapp.com">
                    support@thinkitdoneapp.com
                  </a>{" "}
                  or review the{" "}
                  <a className="font-semibold underline underline-offset-4" href="/refund">
                    Refund Policy
                  </a>
                  .
                </div>
              </div>
            ) : null}
            </div>
          </section>

          <aside className="relative overflow-hidden rounded-[26px] bg-white/78 shadow-[0_24px_60px_rgba(236,72,153,0.14)] ring-1 ring-white/60 backdrop-blur-xl md:rounded-[34px]">
            <div className="border-b border-slate-200/70 px-5 py-4 md:px-6 md:py-5">
              <h2 className="text-xl font-bold tracking-[-0.03em] text-[#0f172a] md:text-2xl">Choose renewal period</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">Applies to this customer hub only. No new hub will be generated.</p>
            </div>

            <div className="space-y-5 px-5 py-5 md:px-6 md:py-6">
              {showRenewOptions && <div className="grid gap-3">
                {RENEW_OPTIONS.map((option) => {
                  const isSelected = option.id === selectedRenewId;
                  const amount = currentQuote?.periods.find(p => p.id === option.id)?.amountCents;
                  const priceLabel = amount && currentQuote ? quoteMoney(amount, currentQuote.currency) : "—";
                  const dailyPrice = amount && currentQuote ? quoteMoney(Math.round(amount / option.days), currentQuote.currency) : "—";
                  const best = currentQuote?.periods.reduce((a, b) => a.amountCents / a.days <= b.amountCents / b.days ? a : b);
                  const isBestValue = option.id === best?.id;

                  return (
                    <button
                      key={option.id}
                      type="button"
                      disabled={renewalBlocked || isSubmitting || isVerifyingPayment || checkout.canceling}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedRenewId(option.id)}
                      className={`rounded-[20px] border px-4 py-3.5 text-left transition-all md:rounded-[22px] md:px-5 md:py-4 ${
                        isSelected
                          ? "scale-[1.015] border-fuchsia-400 bg-[linear-gradient(135deg,rgba(250,245,255,0.98),rgba(253,242,248,0.98))] shadow-[0_16px_34px_rgba(217,70,239,0.13)]"
                          : "border-slate-200/70 bg-white/92 shadow-[0_10px_24px_rgba(15,23,42,0.04)] hover:border-fuchsia-200"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="text-[21px] font-extrabold leading-none tracking-[-0.03em] text-[#0f172a] md:text-[23px]">{priceLabel}</div>
                            {isBestValue ? (
                              <div className="inline-flex items-center rounded-full border border-fuchsia-200 bg-fuchsia-50 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-fuchsia-600">
                                Best value
                              </div>
                            ) : null}
                          </div>

                          <div className="mt-1.5 text-sm font-semibold text-[#0f172a]">
                            {option.label} renewal
                          </div>

                          <div className="mt-2 space-y-1 text-[12px] leading-4 text-slate-500">
                            <div>
                              {isBestValue ? "Best value" : option.id === "30d" ? "Short extension" :
                                option.id === "90d" ? "Fewer renewals" : "Longer extension"}
                            </div>
                            <div>{dailyPrice} / day</div>
                          </div>
                        </div>

                        <div
                          className={`inline-flex h-5 w-5 flex-none items-center justify-center rounded-full border ${
                            isSelected
                              ? "border-fuchsia-500 bg-fuchsia-500 text-white"
                              : "border-slate-300 bg-white text-transparent"
                          }`}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>}

              <div className="text-center text-[12px] font-medium text-slate-500">
                {canRenewCloud && !renewalBlocked && (hasRenewSuccess
                  ? "Need more time? You can renew again to extend your cloud service."
                  : "Keep your customer hub active")}
              </div>

              {!canRenewCloud && <div role="status" className="text-sm leading-6 text-slate-600">
                {!isPageReady ? "Checking cloud status…" : availability === "unavailable" ? "This cloud store can no longer be renewed." : !storeId ? "Select a customer hub from History to renew." : statusError || verified ? "Unable to verify cloud status." : "Checking cloud status…"}
                {(statusError || (verified && availability === "unknown")) && <button type="button" className="ml-2 font-semibold underline" onClick={() => setStatusAttempt(n => n + 1)}>Retry</button>}
              </div>}
              {renewalBlocked && <div role="status" className="text-sm leading-6 text-slate-600">
                {pendingCheckout && checkout.url ? "To change your plan, cancel this order first." :
                  renewalFailed ? <span className="text-red-600">Renewal failed. Please contact support via the website chat.</span> :
                    "A previous renewal is being checked. Please check again before paying."}
                {(!pendingCheckout || !checkout.url) && <button type="button" className="ml-2 font-semibold underline" onClick={refreshCheckout}>Check again</button>}
              </div>}
              {showRenewOptions && <div className="space-y-4">
              <button
                type="button"
                disabled={isSubmitting || isVerifyingPayment || isRefreshingCloudStatus || checkout.canceling || !canRenewCloud || (renewalBlocked && !checkout.url)}
                onClick={async () => {
                  if (checkout.url) { checkout.resume(); return; }
                  if (!canRenewCloud || renewalBlocked) {
                    setSubmitError("This cloud store is no longer renewable.");
                    return;
                  }

                  const paymentWindow = window.open("about:blank", "_blank");
                  if (paymentWindow) paymentWindow.opener = null;
                  let handedOff = false;
                  try {
                    setIsSubmitting(true);
                    setSubmitError("");
                    let latest: RenewalStore;
                    try {
                      latest = await fetchRenewalStore(storeId);
                    } catch {
                      setVerifiedStore(null);
                      setStatusError(true);
                      throw new Error("Unable to verify cloud status. Please retry.");
                    }
                    if (latest.renewal?.blockingOrder) {
                      setQuote({ storeId, value: latest });
                      return;
                    }
                    const latestPrice = latest.periods.find(p => p.id === selectedRenewId)?.amountCents;
                    if (latestPrice !== selectedPrice || latest.currency !== currentQuote?.currency) {
                      setQuote({ storeId, value: latest });
                      setSubmitError("Prices changed. Review the updated price before continuing.");
                      return;
                    }
                    const latestAvailability = renewalAvailability(latest.service_status, latest.service_end_at, latest.delete_at, Date.now());
                    if (latestAvailability !== availability || latest.service_end_at !== verified?.end) {
                      setVerifiedStore({ storeId, status: latest.service_status, end: latest.service_end_at, deletion: latest.delete_at });
                      setCloudStatus(latestAvailability === "unavailable" ? "deleted" : latestAvailability === "payment" && latest.service_end_at ? "read_only" : latest.service_status);
                      setCloudExpiresAt(latest.service_end_at || "");
                      setSubmitError("Cloud status changed. Review the renewal details before continuing.");
                      return;
                    }
                    if (latestAvailability !== "scheduled" && latestAvailability !== "payment") return;

const response = await fetch("/api/paypal/create-renew-order", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    storeId,
    renewId: selectedRenewId,
    expectedAmount: selectedPrice,
    expectedCurrency: currentQuote?.currency,
  }),
});

const data = await response.json();

if (!response.ok || !data?.ok || !data?.url) {
  throw new Error(data?.error || "Failed to create PayPal renewal order.");
}

                    if (paymentWindow) paymentWindow.location.href = data.url;
                    else window.location.href = data.url;
                    handedOff = true;
                    setStatusAttempt(n => n + 1);
                  } catch (error) {
                    setSubmitError(error instanceof Error ? error.message : "Failed to renew cloud access.");
                  } finally {
                    if (!handedOff) paymentWindow?.close();
                    setIsSubmitting(false);
                  }
                }}
                className="group relative w-full overflow-hidden rounded-[22px] bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-6 py-4 text-sm font-semibold text-white shadow-[0_28px_60px_rgba(236,72,153,0.32)] transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_35px_80px_rgba(236,72,153,0.45)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-70"
              >
                <div className="absolute inset-0 bg-[linear-gradient(120deg,transparent_0%,rgba(255,255,255,0.16)_40%,transparent_72%)] opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
                <div className="relative flex items-center justify-center gap-2">
                  <span className="text-[15px]">
                    {pendingCheckout && checkout.url ? "Resume PayPal" : renewalBlocked ? "Check payment" : !canRenewCloud
                      ? statusError || verified ? "Verification required" : "Checking cloud status…"
                      : isVerifyingPayment
                        ? "Verifying payment..."
                        : isRefreshingCloudStatus
                          ? "Refreshing cloud status..."
                          : isSubmitting
                            ? "Redirecting to PayPal..."
                            : `Continue with PayPal · ${renewPrice}`}
                  </span>
                  <ArrowRight className="h-[15px] w-[15px] text-white/80 transition-transform duration-300 group-hover:translate-x-0.5" />
                </div>
              </button>
                <button type="button" onClick={checkout.cancel}
                  disabled={!checkout.url || checkout.canceling || isSubmitting || isVerifyingPayment}
                  className="flex w-full items-center justify-center rounded-[20px] border border-slate-200 bg-white px-5 py-3 text-sm font-medium text-[#475569] transition hover:border-indigo-300 hover:text-indigo-600 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:border-slate-200 disabled:hover:text-slate-400">
                  {checkout.canceling ? "Canceling order…" : "Cancel order"}
                </button>
              </div>}
              {checkout.feedback && <div role="status" className={checkout.feedback.error ? "text-sm text-red-600" : "text-sm text-slate-600"}>{checkout.feedback.text}</div>}

              <div className="space-y-2 break-words text-center text-[12px] leading-5 text-slate-500">
                <div>
                  By continuing, you agree to the{" "}
                  <a className="font-semibold text-[#0f172a] underline underline-offset-4" href="/terms">
                    Terms of Service
                  </a>{" "}
                  and{" "}
                  <a className="font-semibold text-[#0f172a] underline underline-offset-4" href="/refund">
                    Refund Policy
                  </a>
                  .
                </div>
                <div>
                  Secure PayPal payment · Cloud renewal payments are generally non-refundable once the renewed cloud service period starts.
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  window.location.href = "/history";
                }}
                className="flex w-full items-center justify-center gap-2 rounded-[20px] border border-slate-200 bg-white px-5 py-3 text-sm font-medium text-[#475569] transition hover:border-indigo-300 hover:text-indigo-600"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to History
              </button>
            </div>
          </aside>
        </div>
      </section>
    </main>
  );
}
