import { test, expect, type Page } from "@playwright/test";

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

async function prepareGuestChat(page: Page, initialMessages = [{
  id: "33333333-3333-4333-8333-333333333333",
  senderRole: "user",
  body: "Earlier support message",
  createdAt: baseTime,
}], olderMessages: typeof initialMessages = []) {
  const sent: string[] = [];
  let currentMessages = [...initialMessages];
  let messageLoads = 0;
  let bootstrapped = false;

  await page.addInitScript(({ sessionId }) => {
    window.localStorage.setItem("ndjc_support_guest_session_id", sessionId);
  }, { sessionId: guestSessionId });

  await page.route("**/api/chat/conversation?*", route => route.fulfill({ json: {
    ok: true,
    conversation: bootstrapped ? conversation() : null,
  } }));
  await page.route("**/api/chat/bootstrap", route => {
    bootstrapped = true;
    return route.fulfill({ json: {
      ok: true,
      conversation: {
        id: conversationId,
        guestSessionId,
        userEmail: null,
        userName: null,
        sourcePath: "/",
        accessToken,
      },
    } });
  });
  await page.route("**/api/chat/contact", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/chat/messages**", async route => {
    if (route.request().method() === "GET") {
      messageLoads += 1;
      const url = new URL(route.request().url());
      const older = url.searchParams.has("beforeAt");
      await route.fulfill({ json: {
        ok: true,
        messages: older ? olderMessages : currentMessages,
        hasMore: !older && olderMessages.length > 0,
      } });
      return;
    }

    const body = route.request().postDataJSON();
    sent.push(body.body);
    if (body.body === "recent duplicate") {
      await route.fulfill({ json: { ok: true, duplicateSkipped: true } });
      return;
    }
    currentMessages = [...currentMessages, {
      id: `guest-message-${sent.length}`,
      senderRole: "user",
      body: body.body,
      createdAt: new Date(Date.now() + sent.length * 1000).toISOString(),
    }];
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/");
  await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
  return { sent, getMessageLoads: () => messageLoads };
}

test("访客首次打开聊天后立即加载历史消息", async ({ page }) => {
  const chat = await prepareGuestChat(page);

  await expect(page.getByText("Earlier support message", { exact: true })).toBeVisible({ timeout: 3500 });
  expect(chat.getMessageLoads()).toBe(1);
});

test("访客加载更早消息后保留当前消息", async ({ page }) => {
  await prepareGuestChat(page, undefined, [{
    id: "11111111-1111-4111-8111-111111111111",
    senderRole: "admin",
    body: "Older reply",
    createdAt: "2026-12-24T07:00:00.000Z",
  }]);

  await expect(page.getByText("Earlier support message", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText("Older reply", { exact: true })).toBeVisible();
  await expect(page.getByText("Earlier support message", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load earlier messages" })).toHaveCount(0);
});

test("重复消息不会被当成成功清空，访客可以正常发送新消息", async ({ page }) => {
  const chat = await prepareGuestChat(page, []);
  const composer = page.getByPlaceholder("Type your message…");

  await expect(composer).toBeEnabled();
  await composer.fill("regular question");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("regular question", { exact: true })).toBeVisible();

  await composer.fill("recent duplicate");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "recently sent" })).toBeVisible();
  await expect(composer).toHaveValue("recent duplicate");
  expect(chat.sent).toEqual(["regular question", "recent duplicate"]);
});

