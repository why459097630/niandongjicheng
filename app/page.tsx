import HomePage from "@/components/home/HomePage";
import { publicPageMetadata, SITE_URL } from "@/lib/seo/site";

export const metadata = publicPageMetadata(
  "/",
  "Think it Done | Booking & Customer Hub for Local Businesses",
  "Online bookings, customer chat and push updates in one branded hub. Built for local businesses with flexible staff management.",
);

const structuredData = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Think it Done",
  url: SITE_URL,
  applicationCategory: "BusinessApplication",
  operatingSystem: "Web",
  description: "A branded customer hub for local businesses with online bookings, customer chat and updates.",
};

export default function Page() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
      />
      <HomePage />
    </>
  );
}
