import type { Metadata } from "next";

export const SITE_URL = "https://www.thinkitdoneapp.com";

export const PUBLIC_PATHS = ["/", "/builder", "/privacy", "/terms", "/refund", "/trust"] as const;

export const privatePageMetadata: Metadata = {
  robots: { index: false, follow: true },
};

export function publicPageMetadata(
  path: (typeof PUBLIC_PATHS)[number],
  title: string,
  description: string,
): Metadata {
  const url = `${SITE_URL}${path}`;
  const image = `${SITE_URL}/ndjc-logo.png`;

  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: "Think it Done",
      url,
      title,
      description,
      images: [{ url: image, width: 1000, height: 1000, alt: "Think it Done" }],
    },
    twitter: { card: "summary", title, description, images: [image] },
  };
}
