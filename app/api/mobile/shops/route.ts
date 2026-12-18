import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import sharp from "sharp";
import { provisionStore } from "@/lib/build/provisionStore";
import { startPwaGeneration } from "@/lib/pwa/startPwaGeneration";
import { syncAuthUserProfile } from "@/lib/build/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_LOGO = 5 * 1024 * 1024;
const response = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, status: number) => response({ ok: false, error }, status);

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing server configuration");
  return value;
}
function service(url: string, key: string): SupabaseClient {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
function webCloud() {
  return createAdminClient();
}
function appCloud() {
  return service(required("APP_CLOUD_SUPABASE_URL"), required("APP_CLOUD_SUPABASE_SECRET_KEY"));
}
function pwaBase(): string {
  const value = process.env.PWA_BASE_URL?.trim() || process.env.NEXT_PUBLIC_PWA_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.SITE_URL?.trim();
  if (!value) throw new Error("Missing PWA base URL");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("Invalid PWA base URL");
  return value.replace(/\/+$/, "");
}
async function authenticate(req: NextRequest, web: SupabaseClient): Promise<User | null> {
  const match = /^Bearer ([^\s]+)$/i.exec(req.headers.get("authorization") || "");
  if (!match) return null;
  const { data, error } = await web.auth.getUser(match[1]);
  if (error || !data.user) return null;
  const user = data.user;
  const providers: unknown = user.app_metadata?.providers;
  if (!user.email || !user.email_confirmed_at ||
      !(user.app_metadata?.provider === "google" || (Array.isArray(providers) && providers.includes("google"))))
    return null;
  return user;
}
function cloudStatus(store: { service_status: string; service_end_at: string | null; delete_at: string | null }): string {
  const now = Date.now();
  if (store.service_status === "deleted" || (store.delete_at && Date.parse(store.delete_at) <= now)) return "deleted";
  if (store.service_status === "read_only" || (store.service_end_at && Date.parse(store.service_end_at) <= now)) return "read_only";
  return store.service_status === "active" ? "active" : "unknown";
}

export async function GET(req: NextRequest) {
  try {
    const web = webCloud();
    const user = await authenticate(req, web);
    if (!user) return fail("Please sign in with Google.", 401);
    const params = req.nextUrl.searchParams;
    const limit = Number(params.get("limit") || "30");
    const offset = Number(params.get("offset") || "0");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000)
      return fail("Invalid pagination.", 400);
    const { data, error } = await web.from("builds")
      .select("store_id,app_name,created_at,status,run_id")
      .eq("user_id", user.id).not("store_id", "is", null).eq("status", "success")
      .order("created_at", { ascending: false }).order("run_id", { ascending: false })
      .range(offset, offset + limit);
    if (error) throw new Error("Build list unavailable");
    const rows = data || [];
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const ids = [...new Set(page.map(row => String(row.store_id)))];
    const stores = new Map<string, { service_status: string; service_end_at: string | null; delete_at: string | null }>();
    const logos = new Map<string, string>();
    if (ids.length) {
      const cloud = appCloud();
      const [s, p] = await Promise.all([
        cloud.from("stores").select("store_id,service_status,service_end_at,delete_at").in("store_id", ids),
        cloud.from("store_pwa_profiles").select("store_id,display_logo_url").in("store_id", ids),
      ]);
      if (s.error || p.error) throw new Error("Store cloud unavailable");
      for (const row of s.data || []) stores.set(String(row.store_id), row);
      for (const row of p.data || []) logos.set(String(row.store_id), String(row.display_logo_url || ""));
    }
    const base = pwaBase();
    const items = page.map(row => {
      const id = String(row.store_id);
      const store = stores.get(id);
      return { id, name: row.app_name, logo: logos.get(id) || "", created: row.created_at,
        url: base + "/pwa/" + encodeURIComponent(id),
        status: store ? cloudStatus(store) : "unknown", expires: store?.service_end_at || "" };
    });
    return response({ ok: true, items, nextOffset: hasMore ? offset + limit : null });
  } catch {
    return fail("Unable to load shops. Please try again.", 503);
  }
}

// Verify any existing merchant password before provisionStore links an existing account.
// The original provisioning function can reuse an existing email without checking its password.
async function verifyExistingMerchant(cloud: SupabaseClient, email: string, password: string): Promise<boolean> {
  let found = false;
  for (let page = 1; page <= 100; page++) {
    const { data, error } = await cloud.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("Merchant lookup unavailable");
    if (data.users.some(u => u.email?.trim().toLowerCase() === email)) { found = true; break; }
    if (data.users.length < 1000) break;
    if (page === 100) throw new Error("Merchant lookup limit reached");
  }
  if (!found) return true;
  const verifier = service(required("APP_CLOUD_SUPABASE_URL"), required("APP_CLOUD_SUPABASE_SECRET_KEY"));
  const { error } = await verifier.auth.signInWithPassword({ email, password });
  await verifier.auth.signOut({ scope: "local" }).catch(() => null);
  return !error;
}

export async function POST(req: NextRequest) {
  try {
    const web = webCloud();
    const user = await authenticate(req, web);
    if (!user) return fail("Please sign in with Google.", 401);
    const length = Number(req.headers.get("content-length") || "0");
    if (length > MAX_LOGO + 65536) return fail("Logo must be 5 MB or smaller.", 413);
    const contentType = req.headers.get("content-type") || "";
    if (!contentType.startsWith("multipart/form-data;")) return fail("Expected multipart form data.", 400);
    const reader = req.body?.getReader();
    if (!reader) return fail("Request body is required.", 400);
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_LOGO + 65536) {
        await reader.cancel();
        return fail("Request is too large.", 413);
      }
      chunks.push(part.value);
    }
    const body = new Uint8Array(total);
    let position = 0;
    for (const chunk of chunks) { body.set(chunk, position); position += chunk.byteLength; }
    const form = await new Response(body.buffer, { headers: { "Content-Type": contentType } }).formData();
    const name = String(form.get("name") || "").trim();
    const email = String(form.get("email") || "").trim().toLowerCase();
    const password = String(form.get("password") || "");
    const logo = form.get("logo");
    if (!name || name.length > 100) return fail("Enter a shop name up to 100 characters.", 400);
    if (email !== user.email!.trim().toLowerCase())
      return fail("Use your verified Google email for the merchant account.", 400);
    if (password.length < 6 || password.length > 64) return fail("Password must be 6–64 characters.", 400);
    if (!(logo instanceof File) || logo.size < 1 || logo.size > MAX_LOGO ||
        !["image/png", "image/jpeg", "image/webp"].includes(logo.type))
      return fail("Choose a PNG, JPG or WebP logo under 5 MB.", 400);
    const bytes = Buffer.from(await logo.arrayBuffer());
    let png: Buffer;
    try {
      const image = sharp(bytes, { limitInputPixels: 40000000, failOn: "error" });
      const meta = await image.metadata();
      if (!meta.format || !["png", "jpeg", "webp"].includes(meta.format))
        return fail("Invalid logo image.", 400);
      png = await image.resize(1024, 1024, { fit: "cover" }).png().toBuffer();
    } catch {
      return fail("Unable to process logo image.", 400);
    }
    return await createShop(web, user, name, email, password, "data:image/png;base64," + png.toString("base64"));
  } catch {
    return fail("Unable to create shop. Check your shop list before retrying.", 503);
  }
}

async function createShop(web: SupabaseClient, user: User, name: string, email: string, password: string, iconDataUrl: string) {
  const since = new Date(Date.now() - 86400000).toISOString();
  const { count, error } = await web.from("builds").select("id", { count: "exact", head: true })
    .eq("user_id", user.id).eq("plan", "free").gte("created_at", since);
  if (error) throw new Error("Quota unavailable");
  if ((count || 0) >= 3) return fail("Free generation limit reached for the last 24 hours.", 429);
  if (!(await verifyExistingMerchant(appCloud(), email, password)))
    return fail("This merchant account already exists. Enter its existing password.", 409);
  await syncAuthUserProfile(web, user);
  // Validate configuration before allocating a store.
  pwaBase();
  const provision = await provisionStore({ module: "feature-showcase", plan: "free", adminName: email, adminPassword: password });
  if (!provision.ok) throw new Error("Provisioning failed");
  const result = await startPwaGeneration(web, {
    appName: name, module: "feature-showcase", uiPack: "ui-pack-showcase-greenpink",
    plan: "free", iconDataUrl, storeId: provision.storeId, userId: user.id,
    merchantEmail: email, buildPriority: "free",
  });
  if (!result.ok) throw new Error("Generation failed");
  return response({ ok: true, storeId: provision.storeId });
}
