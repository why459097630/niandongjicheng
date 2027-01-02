import type { Metadata } from "next";

export const SITE_URL = "https://www.thinkitdoneapp.com";

export const PUBLIC_PATHS = ["/", "/builder", "/privacy", "/terms", "/refund", "/trust"] as const;

export const privatePageMetadata: Metadata = {
  robots: { index: false, follow: true },
};
