import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Customer Hub Builder | Think it Done",
  description: "Create a branded customer hub for your local business with online bookings, customer chat and updates.",
  alternates: { canonical: "/builder" },
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
