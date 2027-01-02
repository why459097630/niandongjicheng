import type { Metadata } from "next";
import LegalPageShell from "@/components/legal/LegalPageShell";

export const metadata: Metadata = {
  alternates: { canonical: "/refund" },
  title: "Refund Policy | Think it Done",
  description: "This policy explains how we review payment issues and refund requests for cloud renewals.",
};

export default function RefundPage() {
  return (
    <LegalPageShell
      badge="Refund"
      title="Refund Policy"
      description="This policy explains how we review payment issues and refund requests for cloud renewals."
    >
      <div className="space-y-8 text-[15px] leading-[1.85] text-[#475569]">
        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Free generation
          </h2>
          <p className="mt-3">
            Customer hub generation is free and includes a 14-day cloud trial. If generation fails, contact support with your account email and any available generation details.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Cloud renewal
          </h2>
          <p className="mt-3">
            Cloud renewal purchases cover the selected 30-day, 90-day, or 180-day period. Renewals are generally non-refundable once the renewed service has been applied, subject to applicable law.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Failed or duplicate payments
          </h2>
          <p className="mt-3">
            If payment fails, you are charged more than once, or payment succeeds without the expected cloud access, contact support. We review the payment status, amount, currency, and whether the service was applied before determining the next step.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            Refund review and status
          </h2>
          <p className="mt-3">
            For eligible paid orders where the service was not delivered, we may initiate a refund after review. A refund can remain pending while the payment provider processes it or while the result is being verified. Contact support for an update if the status is unclear.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#0f172a]">
            What to include
          </h2>
          <p className="mt-3">
            Send your account email, order reference if available, payment date, payment provider, and a brief description. Do not send full card numbers, passwords, or security codes.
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
