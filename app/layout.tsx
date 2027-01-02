import type { Metadata } from "next";
import { SITE_URL } from "@/lib/seo/site";
import { Suspense } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import PageViewTracker from "@/components/analytics/PageViewTracker";
import FloatingChatGate from "@/components/chat/FloatingChatGate";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Think it Done",
  description: "Think it Done helps local businesses create a branded PWA customer hub.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Suspense fallback={null}>
          <PageViewTracker />
        </Suspense>
        {children}
        <FloatingChatGate />
      </body>
    </html>
  );
}