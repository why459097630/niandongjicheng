import type { BrowserContext, APIRequestContext } from "@playwright/test";

export const ids = {
  alice: "11111111-1111-4111-8111-111111111111",
  bob: "22222222-2222-4222-8222-222222222222",
  admin: "33333333-3333-4333-8333-333333333333",
} as const;
export type Account = keyof typeof ids;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function session(account: Account) {
  const user = { id: ids[account], email: account + "@example.test", aud: "authenticated",
    role: "authenticated", email_confirmed_at: new Date().toISOString(),
    app_metadata: { provider: "google", providers: ["google"] }, user_metadata: {} };
  const expires_at = Math.floor(Date.now()/1000)+3600;
  const access_token = encode({alg:"HS256",typ:"JWT"})+"."+encode({sub:user.id,role:"authenticated",exp:expires_at})+".fixture";
  return { access_token, refresh_token: "fixture", token_type: "bearer", expires_in: 3600, expires_at, user };
}
export async function signIn(context: BrowserContext, account: Account) {
  const value = "base64-" + encode(session(account));
  await context.addCookies([{ name: "sb-127-auth-token", value, domain: "localhost", path: "/",
    httpOnly: false, secure: false, sameSite: "Lax" }]);
}
export const fixtureUrl = "http://127.0.0.1:54321";
export async function reset(request: APIRequestContext) {
  const response = await request.post(fixtureUrl + "/__fixture/reset");
  if (!response.ok()) throw Error("Fixture reset failed");
}
export async function state(request: APIRequestContext) {
  const response = await request.get(fixtureUrl + "/__fixture/state");
  if (!response.ok()) throw Error("Fixture state failed");
  return response.json();
}
export async function seed(request: APIRequestContext, data: object) {
  const response = await request.post(fixtureUrl + "/__fixture/seed", { data });
  if (!response.ok()) throw Error("Fixture seed failed");
}
export async function fault(request: APIRequestContext, key: string, count = 1) {
  const response = await request.post(fixtureUrl + "/__fixture/fault", { data: { key, count } });
  if (!response.ok()) throw Error("Fixture fault failed");
}
