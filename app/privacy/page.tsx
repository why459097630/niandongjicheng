import type { Metadata } from "next";
import LegalPageShell from "@/components/legal/LegalPageShell";

export const metadata: Metadata = {
  alternates: { canonical: "/privacy" },
  title: "Privacy Policy | Think it Done",
  description: "This policy explains how Think it Done handles information through the website, builder, cloud service, payments, and support.",
};

export default function PrivacyPage() {
  return (
    <LegalPageShell
      badge="Privacy"
      title="Privacy Policy"
      description="This policy explains how Think it Done handles information through the website, builder, cloud service, payments, and support."
    >
      <div className="space-y-8 text-[15px] leading-[1.85] text-[#475569]">
        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Information we collect
          </h2>
          <p className="mt-3">
            We may process account and contact information, builder inputs, business names, uploaded images, generation records, order and payment status, and support messages. Customer hub features may process business listings, bookings, chat messages, and announcement data.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Website visits and analytics
          </h2>
          <p className="mt-3">
            We record page paths, session identifiers, referrer information, URL query parameters, and campaign fields such as UTM source, medium, and campaign. A session identifier is stored in browser session storage to help group page visits. Avoid putting sensitive information in URLs.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            How information is used
          </h2>
          <p className="mt-3">
            We use information to generate and operate customer hubs, provide cloud access, process and verify payments, respond to support requests, maintain security, troubleshoot issues, and understand website usage.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Payments and service providers
          </h2>
          <p className="mt-3">
            Payment providers handle payment information under their own policies. We use payment status and transaction references to manage orders and renewals. We may share limited information with providers that support hosting, storage, authentication, payments, email, analytics, or support.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Business and customer data
          </h2>
          <p className="mt-3">
            Merchants use customer hub information to manage their own business and customer interactions. We do not sell customer data. If your question concerns information held by a particular business, you may also contact that business directly.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Retention and deletion
          </h2>
          <p className="mt-3">
            Cloud access includes a 14-day trial. After a cloud period expires, data remains read-only for 14 days and is then scheduled for deletion if the merchant does not renew. Account, order, support, and security records may be retained as needed for service operations, disputes, or legal obligations.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Privacy requests
          </h2>
          <p className="mt-3">
            To ask about access, correction, or deletion of your personal information, contact support. We may need to verify your identity and will handle requests according to applicable law. Some records may need to be retained.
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
