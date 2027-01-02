import { publicPageMetadata } from "@/lib/seo/site";

export const metadata = publicPageMetadata(
  "/builder",
  "Customer Hub Builder | Think it Done",
  "Create a branded customer hub for your local business with online bookings, customer chat and updates.",
);

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
