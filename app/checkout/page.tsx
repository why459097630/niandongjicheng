import { redirect } from "next/navigation";

export default async function CheckoutPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ["appName", "module", "uiPack"]) {
    const value = params[key];
    if (typeof value === "string") query.set(key, value);
  }
  redirect(`/builder${query.size ? "?" + query.toString() : ""}`);
}
