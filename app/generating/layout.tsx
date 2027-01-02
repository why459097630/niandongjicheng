import { privatePageMetadata } from "@/lib/seo/site";

export const metadata = privatePageMetadata;

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
