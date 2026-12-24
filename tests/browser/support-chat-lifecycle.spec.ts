import { openFirstSupportConversation } from "../fixtures/support-ui";
import { test, expect, type BrowserContext } from "@playwright/test";

const id = "22222222-2222-4222-8222-222222222222";
const sessionId = "guest-lifecycle-001";
const token = "test-support-token";

async function mockSupport(context: BrowserContext) {
  let status: "open" | "closed" = "open";
  let started = false;
  let unread = 0;
  let failNextReply = false;
  let failNextMessage = false;
  const messages: { id: string; senderRole: string; body: string; createdAt: string }[] = [];
  const add = (senderRole: string, body: string) => {
    const n = messages.length + 1;
    messages.push({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      senderRole, body, createdAt: `2026-12-24T08:00:${String(n).padStart(2, "0")}.000Z` });
  };
  const conversation = () => ({
    id, guestSessionId: sessionId, accessToken: token, userEmail: "visitor@example.com",
    userName: "Visitor", sourcePath: "/", status, adminUnreadCount: unread, userUnreadCount: 0,
    lastMessagePreview: messages.at(-1)?.body || "", lastMessageAt: "2026-12-24T08:00:00.000Z",
    createdAt: "2026-12-24T08:00:00.000Z", updatedAt: "2026-12-24T08:00:00.000Z",
  });
  await context.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await context.route("**/api/chat/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    const ok = (json: object = {}) => route.fulfill({ json: { ok: true, ...json } });
    if (path === "/api/chat/bootstrap") { started = true; return ok({ conversation: conversation() }); }
    if (path === "/api/chat/conversation") return ok({ conversation: started ? conversation() : null });
    if (path === "/api/chat/contact") return ok();
    if (path === "/api/chat/admin/conversations") return ok({ conversations: started ? [conversation()] : [] });
    if (path === "/api/chat/admin/auto-reply") return ok({ settings: { enabled: false, replyText: "Received", delaySeconds: 10 } });
    if (path === "/api/chat/admin/messages") {
      if (url.searchParams.get("markRead") === "1") unread = 0;
      return ok({ messages, hasMore: false });
    }
    if (path === "/api/chat/admin/status") { status = body.status; return ok({ conversation: conversation() }); }
    if (path === "/api/chat/admin/reply") {
      if (failNextReply) { failNextReply = false; return route.fulfill({ status: 500, json: { ok: false, error: "Reply failed" } }); }
      add("admin", body.body); return ok();
    }
    if (path === "/api/chat/messages" && request.method() === "GET") return ok({ messages, hasMore: false });
    if (path === "/api/chat/messages" && request.method() === "POST") {
      if (failNextMessage) { failNextMessage = false; return route.fulfill({ status: 500, json: { ok: false, error: "Message failed" } }); }
      if (status === "open" && messages.at(-1)?.senderRole === "user" && messages.at(-1)?.body === body.body) {
        return ok({ duplicateSkipped: true });
      }
      status = "open"; unread += 1; add("user", body.body); return ok();
    }
    return route.fulfill({ status: 404, json: { ok: false } });
  });
  return { messages, getStatus: () => status, failReply: () => { failNextReply = true; },
    failMessage: () => { failNextMessage = true; } };
}

test("访客与管理员完成发送、回复、关闭及重新发言", async ({ page, context }) => {
  const support = await mockSupport(context);
  await page.goto("/");
  await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
  const guestComposer = page.getByPlaceholder("Type your message…");
  await expect(guestComposer).toBeEnabled();
  await guestComposer.fill("How do I renew?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("How do I renew?", { exact: true })).toBeVisible();

  const admin = await context.newPage();
  await admin.goto("/admin");
  await admin.getByRole("button", { name: "客服聊天" }).click();
  await openFirstSupportConversation(admin);
  await expect(admin.getByText("How do I renew?", { exact: true }).last()).toBeVisible();
  const reply = admin.getByRole("textbox", { name: "客服回复" });
  await reply.fill("Open cloud renewal.");
  await admin.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(admin.getByText("Open cloud renewal.", { exact: true }).last()).toBeVisible();
  await expect(page.getByText("Open cloud renewal.", { exact: true })).toBeVisible({ timeout: 15000 });

  await admin.getByRole("button", { name: "关闭会话" }).click();
  await expect(admin.getByRole("button", { name: "重新打开" })).toBeVisible();
  expect(support.getStatus()).toBe("closed");
  await guestComposer.fill("One more question");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("One more question", { exact: true })).toBeVisible();
  await expect.poll(() => support.getStatus()).toBe("open");
  await admin.reload();
  await admin.getByRole("button", { name: "客服聊天" }).click();
  await openFirstSupportConversation(admin);
  await expect(admin.getByText("One more question", { exact: true }).last()).toBeVisible();
  await expect(admin.getByRole("button", { name: "关闭会话" })).toBeVisible();
  expect(support.messages.map(message => message.senderRole)).toEqual(["user", "admin", "user"]);
  await admin.close();
});

test("发送失败保留访客与管理员草稿，重试后成功", async ({ page, context }) => {
  const support = await mockSupport(context);
  await page.goto("/");
  await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
  const composer = page.getByPlaceholder("Type your message…");
  await expect(composer).toBeEnabled();
  await composer.fill("Retry this question");
  support.failMessage();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Message failed" })).toBeVisible();
  await expect(composer).toHaveValue("Retry this question");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Retry this question", { exact: true })).toBeVisible();

  const admin = await context.newPage();
  await admin.goto("/admin");
  await admin.getByRole("button", { name: "客服聊天" }).click();
  await openFirstSupportConversation(admin);
  const reply = admin.getByRole("textbox", { name: "客服回复" });
  await reply.fill("Retry this reply");
  support.failReply();
  await admin.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(admin.getByRole("alert").filter({ hasText: "Reply failed" })).toBeVisible();
  await expect(reply).toHaveValue("Retry this reply");
  await admin.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(admin.getByText("Retry this reply", { exact: true }).last()).toBeVisible();
  await admin.close();
});
