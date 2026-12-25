import type { Metadata } from "next";
import LegalPageShell from "@/components/legal/LegalPageShell";

export const metadata: Metadata = {
  title: "Trust & Security | Think it Done",
  description: "Learn how Think it Done handles customer hub generation, cloud access, payments, support, and business data.",
};

export default function TrustPage() {
  return (
    <LegalPageShell
      badge="Trust"
      title="Trust & Security"
      description="Learn how Think it Done handles customer hub generation, cloud access, payments, support, and business data."
    >
      <div className="space-y-8 text-[15px] leading-[1.85] text-[#475569]">
        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Free generation and cloud access
          </h2>
          <p className="mt-3">
            Think it Done lets local businesses generate a branded PWA customer hub for free. Each hub includes 14 days of full cloud access for features such as bookings, customer chat, and announcements.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Manual cloud renewal
          </h2>
          <p className="mt-3">
            After the trial, merchants can choose a 30-day, 90-day, or 180-day cloud renewal. Renewal is initiated by the merchant. We do not automatically charge for another period.
          </p>
          <p className="mt-3">
            If you renew before expiry, the new period starts from the current expiry date. If the service has expired and is still eligible for renewal, the period starts when payment succeeds.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Payment and order support
          </h2>
          <p className="mt-3">
            Payment providers process renewal payments. If a payment is duplicated, fails, or does not result in the expected cloud access, contact support with the order details so we can review the payment and service records.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Cloud data and access
          </h2>
          <p className="mt-3">
            After expiry, cloud data is read-only for 14 days. If the service is not renewed within that period, cloud data is scheduled for deletion and the hub can no longer be renewed.
          </p>
          <p className="mt-3">
            Merchant access to cloud renewal is checked against the relevant business account. See the <a href="/privacy" className="font-semibold underline">Privacy Policy</a> for details on data handling.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Independent developer
          </h2>
          <p className="mt-3">
            Think it Done is built and maintained by an independent developer. Feedback and bug reports help guide improvements.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Contact
          </h2>
          <p className="mt-3">
            For questions, contact{" "}
            <a className="font-semibold text-[#0f172a] underline underline-offset-4" href="mailto:support@thinkitdoneapp.com">
              support@thinkitdoneapp.com
            </a>
            .
          </p>
        </section>
      </div>
    </LegalPageShell>
  );
}
