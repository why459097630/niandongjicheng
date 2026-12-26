import { openFirstSupportConversation, showSupportList } from "../fixtures/support-ui";
import { test, expect } from "@playwright/test";

const conversationId = "22222222-2222-4222-8222-222222222222";
const guestSessionId = "guest-e2e-001";
const accessToken = "guest-access-e2e-token";
const baseTime = "2026-12-24T08:00:00.000Z";

function conversation(status: "open" | "closed" = "open", adminUnreadCount = 1) {
  return {
    id: conversationId,
    guestSessionId,
    userEmail: "visitor@example.com",
    userName: "Visitor",
    sourcePath: "/",
    status,
    lastMessagePreview: "Need help",
    lastMessageAt: baseTime,
    adminUnreadCount,
    userUnreadCount: 0,
    createdAt: baseTime,
    updatedAt: baseTime,
    accessToken,
  };
}

test("Admin 收件箱支持查看、回复、历史分页和关闭会话", async ({ page }) => {
  let currentStatus: "open" | "closed" = "open";
  let currentUnread = 1;
  const replies: string[] = [];
  let loadedOlder = false;
  let autoReplySaved = false;
  let currentMessages = [{
    id: "44444444-4444-4444-8444-444444444444",
    senderRole: "user",
    body: "Need help",
    createdAt: baseTime,
  }];

  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/chat/admin/conversations?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const item = conversation(currentStatus, currentUnread);
    const q = (params.get("q") || "").toLowerCase();
    const filter = params.get("filter");
    const matches = (!q || [item.userEmail, item.userName, item.sourcePath, item.lastMessagePreview, item.status]
      .join(" ").toLowerCase().includes(q)) &&
      (filter !== "unread" || item.adminUnreadCount > 0) && (filter !== "closed" || item.status === "closed");
    return route.fulfill({ json: { ok: true, conversations: matches ? [item] : [] } });
  });
  await page.route("**/api/chat/admin/messages?*", async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("markRead") === "1") currentUnread = 0;
    if (url.searchParams.has("beforeAt")) {
      loadedOlder = true;
      await route.fulfill({ json: { ok: true, messages: [{
        id: "55555555-5555-4555-8555-555555555555",
        senderRole: "user",
        body: "Old support message",
        createdAt: "2026-12-24T07:00:00.000Z",
      }], hasMore: false } });
      return;
    }
    await route.fulfill({ json: { ok: true, messages: currentMessages, hasMore: true } });
  });
  await page.route("**/api/chat/admin/auto-reply", async route => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { ok: true, settings: { enabled: false, replyText: "We received your message.", delaySeconds: 10 } } });
      return;
    }
    autoReplySaved = true;
    await route.fulfill({ json: { ok: true, settings: { enabled: true, replyText: "We received your message.", delaySeconds: 0 } } });
  });
  await page.route("**/api/chat/admin/reply", async route => {
    const body = route.request().postDataJSON();
    replies.push(body.body);
    currentMessages = [...currentMessages, {
      id: "66666666-6666-4666-8666-666666666666",
      senderRole: "admin",
      body: body.body,
      createdAt: "2026-12-24T08:01:00.000Z",
    }];
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/chat/admin/status", async route => {
    currentStatus = route.request().postDataJSON().status;
    await route.fulfill({ json: { ok: true, conversation: conversation(currentStatus, currentUnread) } });
  });

  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await expect(page.getByRole("button", { name: /visitor@example.com/ })).toBeVisible();
  await openFirstSupportConversation(page);
  await expect(page.getByText("Need help", { exact: true }).last()).toBeVisible();
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 360 });
  const thread = page.getByRole("region", { name: "会话内容" });
  if (!(await thread.isVisible())) await page.getByTestId("support-conversation").first().click();
  await expect(thread).toBeVisible();
  await expect(page.getByRole("textbox", { name: "客服回复" })).toBeVisible();
  await expect.poll(async () => (await thread.boundingBox())?.height ?? Infinity).toBeLessThan(360);
  if (originalViewport) await page.setViewportSize(originalViewport);

  await page.getByPlaceholder("写回复内容...").fill("We can help");
  await page.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(page.getByText("We can help", { exact: true })).toBeVisible();
  expect(replies).toEqual(["We can help"]);

  await page.getByRole("button", { name: "加载更早消息" }).click();
  await expect(page.getByText("Old support message", { exact: true })).toBeVisible();
  expect(loadedOlder).toBe(true);

  await page.getByRole("button", { name: "关闭会话" }).click();
  await expect(page.getByRole("button", { name: "重新打开" })).toBeVisible();
  await page.getByRole("button", { name: "重新打开" }).click();
  await expect(page.getByRole("button", { name: "关闭会话" })).toBeVisible();

  await showSupportList(page);
  const search = page.getByPlaceholder("搜索邮箱、页面或消息内容...");
  await search.fill("no matching visitor");
  await expect(page.getByText("No matching conversations.")).toBeVisible();
  await search.clear();
  await page.getByRole("button", { name: /未读 0/ }).click();
  await expect(page.getByText("No matching conversations.")).toBeVisible();
  await page.getByRole("button", { name: "全部" }).click();

  await page.getByText("自动回复设置", { exact: true }).click();
  await page.getByLabel("开启自动回复").check();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "自动回复设置已保存" })).toBeVisible();
  expect(autoReplySaved).toBe(true);
});

test("快速切换会话时迟到的消息不会覆盖当前会话", async ({ page }) => {
  const first = conversation();
  const second = {
    ...conversation(),
    id: "77777777-7777-4777-8777-777777777777",
    guestSessionId: "guest-e2e-002",
    userEmail: "second@example.com",
    lastMessagePreview: "Second question",
  };
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
  let firstRequested = false;
  let firstFinished = false;

  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/chat/admin/conversations?*", route => route.fulfill({ json: {
    ok: true, conversations: [first, second],
  } }));
  await page.route("**/api/chat/admin/auto-reply", route => route.fulfill({ json: {
    ok: true, settings: { enabled: false, replyText: "Received", delaySeconds: 10 },
  } }));
  await page.route("**/api/chat/admin/messages?*", async route => {
    const id = new URL(route.request().url()).searchParams.get("conversationId");
    if (id === first.id) {
      firstRequested = true;
      await firstResponse;
      try {
        await route.fulfill({ json: { ok: true, messages: [{
          id: "88888888-8888-4888-8888-888888888888", senderRole: "user",
          body: "First conversation message", createdAt: baseTime,
        }], hasMore: false } });
      } catch {
        // The browser may have already aborted the previous request.
      } finally {
        firstFinished = true;
      }
      return;
    }
    await route.fulfill({ json: { ok: true, messages: [{
      id: "99999999-9999-4999-8999-999999999999", senderRole: "user",
      body: "Second conversation message", createdAt: baseTime,
    }], hasMore: false } });
  });

  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await openFirstSupportConversation(page);
  await expect.poll(() => firstRequested).toBe(true);
  await showSupportList(page);
  await page.getByRole("button", { name: /second@example.com/ }).click();
  await expect(page.getByText("Second conversation message", { exact: true })).toBeVisible();
  releaseFirst();
  await expect.poll(() => firstFinished).toBe(true);
  await expect(page.getByText("First conversation message", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Second conversation message", { exact: true })).toBeVisible();
});

test("切换会话隔离回复草稿，重复回复保留输入", async ({ page }) => {
  const first = conversation();
  const second = {
    ...conversation(),
    id: "77777777-7777-4777-8777-777777777777",
    guestSessionId: "guest-e2e-002",
    userEmail: "second@example.com",
    lastMessagePreview: "Second question",
  };
  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/chat/admin/conversations?*", route => route.fulfill({ json: {
    ok: true, conversations: [first, second],
  } }));
  await page.route("**/api/chat/admin/messages?*", route => route.fulfill({ json: {
    ok: true, messages: [], hasMore: false,
  } }));
  await page.route("**/api/chat/admin/auto-reply", route => route.fulfill({ json: {
    ok: true, settings: { enabled: false, replyText: "Received", delaySeconds: 10 },
  } }));
  await page.route("**/api/chat/admin/reply", route => route.fulfill({ json: {
    ok: true, duplicateSkipped: true,
  } }));

  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await openFirstSupportConversation(page);
  const composer = page.getByRole("textbox", { name: "客服回复" });
  await composer.fill("Draft for first visitor");
  await showSupportList(page);
  await page.getByRole("button", { name: /second@example.com/ }).click();
  await expect(composer).toHaveValue("");
  await composer.fill("Draft for second visitor");
  await showSupportList(page);
  await page.getByRole("button", { name: /visitor@example.com/ }).click();
  await expect(composer).toHaveValue("Draft for first visitor");
  await page.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "最近已发送" })).toBeVisible();
  await expect(composer).toHaveValue("Draft for first visitor");
});

test("Admin API 未登录时拒绝访问，访客消息接口校验必要字段", async ({ request }) => {
  const conversations = await request.get("/api/chat/admin/conversations?limit=20");
  expect(conversations.status()).toBe(401);

  const reply = await request.post("/api/chat/admin/reply", { data: { conversationId, body: "hello" } });
  expect(reply.status()).toBe(401);

  const invalidGuestMessage = await request.post("/api/chat/messages", { data: { body: "hello" } });
  expect(invalidGuestMessage.status()).toBe(400);
});

test("客服列表翻页、搜索及手机会话返回", async ({ page }) => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    ...conversation(), id: "conversation-" + i, guestSessionId: "guest-" + i,
    userEmail: `visitor${i}@example.com`, adminUnreadCount: 0,
  }));
  await page.route("**/api/admin/access", route => route.fulfill({ json: { ok: true, isAdmin: true } }));
  await page.route("**/api/chat/admin/conversations?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get("q") || "";
    const filtered = rows.filter(row => row.userEmail.includes(query));
    const offset = Number(params.get("offset") || 0);
    return route.fulfill({ json: { ok: true, total: filtered.length, conversations: filtered.slice(offset, offset + 20),
      stats: { total: 25, open: 25, closed: 0, unread: 0, unreadConversations: 0 } } });
  });
  await page.route("**/api/chat/admin/messages?*", route => route.fulfill({ json: {
    ok: true, messages: [{ id: "message-1", senderRole: "user", body: "Thread content", createdAt: baseTime }],
  } }));
  await page.route("**/api/chat/admin/auto-reply", route => route.fulfill({ json: {
    ok: true, settings: { enabled: false, replyText: "Received", delaySeconds: 10 },
  } }));
  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await page.getByRole("navigation", { name: "会话分页" }).getByRole("button", { name: "下一页" }).click();
  await page.getByRole("button", { name: /visitor24@example.com/ }).click();
  await expect(page.getByText("Thread content", { exact: true }).last()).toBeVisible();
  await showSupportList(page);
  await page.getByLabel("搜索会话").fill("visitor23@example.com");
  await expect(page.getByRole("button", { name: /visitor23@example.com/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "会话分页" })).toHaveCount(0);
});
