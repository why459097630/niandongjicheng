import { test, expect } from "@playwright/test";
import { createGuestAccessToken, verifyGuestAccessToken } from "../../lib/chat/guestAccess";

const secretKeys = ["GUEST_CHAT_SECRET", "WEB_SUPABASE_SERVICE_ROLE_KEY", "ADMIN_EMAIL_ALLOWLIST"] as const;
let originalEnv: Partial<Record<(typeof secretKeys)[number], string | undefined>>;

test.beforeEach(() => {
  originalEnv = Object.fromEntries(secretKeys.map(key => [key, process.env[key]]));
  process.env.GUEST_CHAT_SECRET = "test-only-chat-signing-secret";
});

test.afterEach(() => {
  for (const key of secretKeys) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("访客令牌仅允许对应会话，损坏签名返回拒绝", () => {
  const conversationId = "22222222-2222-4222-8222-222222222222";
  const guestSessionId = "guest-e2e-001";
  const token = createGuestAccessToken(conversationId, guestSessionId);

  expect(verifyGuestAccessToken(token, conversationId, guestSessionId)).toBe(true);
  expect(verifyGuestAccessToken(token, conversationId, "another-guest")).toBe(false);
  expect(verifyGuestAccessToken(token.slice(0, -1), conversationId, guestSessionId)).toBe(false);
  expect(verifyGuestAccessToken(`${token}extra`, conversationId, guestSessionId)).toBe(false);
});

test("没有服务端签名密钥时拒绝签发，管理员邮箱不能用作密钥", () => {
  delete process.env.GUEST_CHAT_SECRET;
  delete process.env.WEB_SUPABASE_SERVICE_ROLE_KEY;
  process.env.ADMIN_EMAIL_ALLOWLIST = "admin@example.com";

  expect(() => createGuestAccessToken("conversation", "guest")).toThrow("signing secret");
});
