import type { Metadata } from "next";
import LegalPageShell from "@/components/legal/LegalPageShell";

export const metadata: Metadata = {
  title: "Terms of Service | Think it Done",
  description: "These terms describe the rules for using the Think it Done website, builder, and cloud-connected customer hubs.",
};

export default function TermsPage() {
  return (
    <LegalPageShell
      badge="Terms"
      title="Terms of Service"
      description="These terms describe the rules for using the Think it Done website, builder, and cloud-connected customer hubs."
    >
      <div className="space-y-8 text-[15px] leading-[1.85] text-[#475569]">
        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Service overview
          </h2>
          <p className="mt-3">
            Think it Done enables local businesses to generate a branded PWA customer hub. Available features include business and service listings, bookings, customer chat, announcements, and cloud-connected updates.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Free generation and trial
          </h2>
          <p className="mt-3">
            Customer hub generation is free and includes 14 days of full cloud access. Review your business information and uploaded content before generating or sharing the hub.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Cloud renewal and payment
          </h2>
          <p className="mt-3">
            Merchants may manually purchase 30, 90, or 180 days of cloud service. The website lists $49 for 30 days, $139 for 90 days, and $269 for 180 days. Review the amount and currency shown at checkout before paying. No automatic renewal is initiated by these purchases.
          </p>
          <p className="mt-3">
            For an active service, renewed days are added to the existing expiry date. For an expired service still eligible for renewal, the new period starts when payment succeeds. Payment processing fees may apply where shown.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Expiry and deletion
          </h2>
          <p className="mt-3">
            After expiry, cloud data is read-only for 14 days. Without renewal, it is then scheduled for deletion. A deleted hub cannot be renewed. Keep any records you need before the retention period ends.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            User responsibilities
          </h2>
          <p className="mt-3">
            You are responsible for the accuracy and rights to use the content you submit. Do not use the service for unlawful, fraudulent, abusive, misleading, or infringing activity. Protect your account and contact support if you suspect unauthorized access.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Payments and refunds
          </h2>
          <p className="mt-3">
            If a payment fails, is duplicated, or does not result in the expected service, contact support with your order details. The <a href="/refund" className="font-semibold underline">Refund Policy</a> explains how requests are reviewed.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Service changes and liability
          </h2>
          <p className="mt-3">
            We may update or limit service where needed for maintenance, security, abuse prevention, or operational reasons. To the extent permitted by applicable law, we are not liable for indirect or consequential losses or business outcomes. Nothing in these terms limits rights that cannot legally be excluded.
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
