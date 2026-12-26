import { showSupportList } from "../fixtures/support-ui";
import { test, expect } from "@playwright/test";
import { fault, reset, seed, signIn, state } from "../fixtures/integration";

test.beforeEach(async ({ request }) => reset(request));

test("访客与管理员在独立浏览器会话中收发、重试和关闭客服会话", async ({ page, context }) => {
  const admin = await context.browser()!.newContext({ baseURL: "http://localhost:3201" });
  try {
    await signIn(admin, "admin");
    const panel = await admin.newPage();
    await page.goto("/");
    await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
    await page.getByPlaceholder("Type your message…").fill("Can I book a visit?");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Can I book a visit?", { exact: true })).toBeVisible();
    await panel.goto("/admin");
    await panel.getByRole("button", { name: "客服聊天" }).click();
    await panel.getByRole("button", { name: /游客访客/ }).click();
    await expect(panel.getByText("Can I book a visit?", { exact: true }).last()).toBeVisible();
    await panel.getByRole("textbox", { name: "客服回复" }).fill("Yes, please choose a time.");
    await fault(context.request, "POST /rest/v1/rpc/support_send_admin_message");
    await panel.getByRole("button", { name: "Send customer support reply" }).click();
    await expect(panel.getByText("Failed to send admin reply.")).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "客服回复" })).toHaveValue("Yes, please choose a time.");
    await panel.getByRole("button", { name: "Send customer support reply" }).click();
    await expect(panel.getByText("Yes, please choose a time.", { exact: true }).last()).toBeVisible();
    await expect(page.getByText("Yes, please choose a time.", { exact: true })).toBeVisible({ timeout: 15000 });
    await panel.getByRole("button", { name: "关闭会话" }).click();
    await expect(panel.getByRole("button", { name: "重新打开" })).toBeVisible();
    await panel.getByRole("button", { name: "重新打开" }).click();
    await expect(panel.getByRole("button", { name: "关闭会话" })).toBeVisible();
    const stored = await state(context.request);
    expect(stored.tables.support_messages.map((m: any) => m.sender_role)).toEqual(["user", "admin"]);
  } finally { await admin.close(); }
});

test("访客会话凭据隔离、重复发送与管理员权限", async ({ request, context }) => {
  const a = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "guest-a", sourcePath: "/" } })).json();
  const b = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "guest-b" } })).json();
  const auth = { conversationId: a.conversation.id, guestSessionId: a.conversation.guestSessionId, accessToken: a.conversation.accessToken };
  expect((await request.post("/api/chat/messages", { data: { ...auth, body: "Hello", accessToken: b.conversation.accessToken } })).status()).toBe(403);
  expect((await request.post("/api/chat/messages", { data: { ...auth, body: "Hello" } })).status()).toBe(200);
  expect(await (await request.post("/api/chat/messages", { data: { ...auth, body: "Hello" } })).json()).toMatchObject({ duplicateSkipped: true });
  expect((await request.post("/api/chat/messages", { data: { ...auth, body: "x".repeat(2001) } })).status()).toBe(400);
  for (const path of ["/api/admin/access", "/api/admin/business", "/api/admin/orders", "/api/chat/admin/conversations", "/api/chat/admin/auto-reply"])
    expect((await request.get(path)).status()).toBe(401);
  await signIn(context, "alice");
  for (const path of ["/api/admin/business", "/api/admin/orders", "/api/chat/admin/conversations"])
    expect((await context.request.get(path)).status()).toBe(403);
  const messages = await (await request.get("/api/chat/messages", { params: { ...auth, markRead: "1" } })).json();
  expect(messages.messages).toHaveLength(1);
});

test("自动回复设置、失败恢复及人工回复取消待发送任务", async ({ request, context }) => {
  await signIn(context, "admin");
  const settings = { enabled: true, replyText: "We will reply soon", delaySeconds: 0 };
  expect((await context.request.post("/api/chat/admin/auto-reply", { data: { ...settings, replyText: "" } })).status()).toBe(400);
  expect((await context.request.post("/api/chat/admin/auto-reply", { data: settings })).status()).toBe(200);
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "auto-guest" } })).json();
  const auth = { conversationId: boot.conversation.id, guestSessionId: boot.conversation.guestSessionId, accessToken: boot.conversation.accessToken };
  await request.post("/api/chat/messages", { data: { ...auth, body: "Question" } });
  await fault(request, "POST /rest/v1/rpc/support_process_auto_reply");
  expect((await request.get("/api/chat/messages", { params: auth })).status()).toBe(500);
  const first = await (await request.get("/api/chat/messages", { params: auth })).json();
  expect(first.messages.map((m: any) => m.body)).toEqual(["Question", settings.replyText]);
  const second = await (await request.get("/api/chat/messages", { params: auth })).json();
  expect(second.messages).toHaveLength(2);
  expect((await context.request.post("/api/chat/admin/reply", { data: { conversationId: auth.conversationId, body: "Human reply" } })).status()).toBe(200);
  const stored = await state(request);
  expect(stored.tables.support_conversations[0].auto_reply_pending_message_id).toBeNull();
  expect((await context.request.post("/api/chat/admin/status", { data: { conversationId: auth.conversationId, status: "closed" } })).status()).toBe(200);
  expect((await context.request.post("/api/chat/admin/reply", { data: { conversationId: auth.conversationId, body: "No" } })).status()).toBe(409);
});

test("后台运营、商家与支付页面可切换，订单筛选校验生效", async ({ page, context, request }) => {
  await signIn(context, "alice");
  await page.goto("/admin");
  await expect(page.getByText("你没有权限访问这个后台页")).toBeVisible();
  await context.clearCookies();
  await signIn(context, "admin");
  await page.goto("/admin");
  await expect(page.getByText("查看商家增长、云服务和续费情况")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "网站访客" })).toBeVisible();
  await expect(page.getByText("统计数据加载失败", { exact: false })).toHaveCount(0);
  await fault(request, "GET /rest/v1/profiles");
  const failedRefresh = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/admin/business" && response.status() === 500);
  await page.getByRole("button", { name: "刷新" }).click();
  await failedRefresh;
  await expect(page.getByText("统计数据加载失败，请稍后重试。")).toBeVisible();
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByText("统计数据加载失败，请稍后重试。")).toHaveCount(0);
  await page.getByRole("button", { name: "商家记录" }).click();
  await page.getByRole("button", { name: "支付处理" }).click();
  expect((await context.request.get("/api/admin/orders?status=invalid")).status()).toBe(400);
  expect((await context.request.get("/api/admin/orders?page=0")).status()).toBe(400);
  expect((await context.request.get("/api/admin/orders")).status()).toBe(200);
  await fault(request, "GET /rest/v1/profiles");
  expect((await context.request.get("/api/admin/business")).status()).toBe(500);
  expect((await context.request.get("/api/admin/business")).status()).toBe(200);
});

test("后台商家列表筛选和分页使用实际数据", async ({ page, context, request }) => {
  const now = Date.now();
  const builds = Array.from({ length: 13 }, (_, i) => ({
    id: "b" + i, user_id: "owner", run_id: "r" + i, app_name: "Merchant " + i,
    store_id: "store_" + i, status: "success", plan: "free", created_at: new Date(now-i*1000).toISOString(),
  }));
  const stores = builds.map((b, i) => ({ store_id: b.store_id, service_status: i === 12 ? "read_only" : "active",
    service_end_at: new Date(now + (i === 12 ? -1 : 5)*86400000).toISOString(), delete_at: new Date(now+20*86400000).toISOString() }));
  await seed(request, { tables: { builds, profiles: [{ id: "owner", email: "owner@example.test", created_at: new Date(now).toISOString() }] }, cloud: { stores } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "商家记录" }).click();
  await expect(page.getByText("Merchant 0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("Merchant 12", { exact: true })).toBeVisible();
  await page.getByLabel("排序").selectOption("expires");
  await expect(page.locator("article").first()).toContainText("Merchant 12");
  await page.getByLabel("云端状态").selectOption("expired");
  await expect(page.getByText("Merchant 12", { exact: true })).toBeVisible();
  await page.getByLabel("搜索商家").fill("does not exist");
  await expect(page.getByText("没有符合条件的商家记录。")).toBeVisible();
});

test("访客联系资料保存失败不阻断发送，管理员可筛选未读会话", async ({ page, context, request }) => {
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "older-unread" } })).json();
  const auth = { conversationId: boot.conversation.id, guestSessionId: boot.conversation.guestSessionId,
    accessToken: boot.conversation.accessToken };
  expect((await request.post("/api/chat/messages", { data: { ...auth, body: "Unread follow-up" } })).status()).toBe(200);
  let attempts = 0;
  await page.route("**/api/chat/contact", route => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 500, json: { ok: false, error: "Contact unavailable" } })
      : route.continue();
  });
  await page.goto("/");
  await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
  await page.getByRole("button", { name: /Add contact info/ }).click();
  await page.getByPlaceholder("Your name").fill("Guest One");
  await expect.poll(() => attempts).toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await page.getByPlaceholder("Type your message…").fill("Contact follow-up");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Contact follow-up", { exact: true })).toBeVisible();
  await expect.poll(async () => (await state(request)).tables.support_conversations
    ?.some((row: any) => row.user_name === "Guest One")).toBeTruthy();
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  const search = page.getByPlaceholder("搜索邮箱、页面或消息内容...");
  await search.fill("does-not-exist");
  await expect(page.getByText("No matching conversations.")).toBeVisible();
  await search.fill("Contact follow-up");
  await expect(page.getByRole("button", { name: /Contact follow-up/ })).toBeVisible();
  await search.fill("");
  await page.getByRole("button", { name: /^未读/ }).click();
  await expect(page.getByRole("button", { name: /Unread follow-up/ })).toBeVisible();
  await page.getByRole("button", { name: /Unread follow-up/ }).click();
  await expect(page.getByText("Unread follow-up", { exact: true }).last()).toBeVisible();
  await showSupportList(page);
  await expect(page.getByRole("button", { name: /Unread follow-up/ })).toHaveCount(0);
});

test("客服消息游标分页和无效游标", async ({ request, context }) => {
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "cursor-guest" } })).json();
  const auth = { conversationId: boot.conversation.id, guestSessionId: boot.conversation.guestSessionId, accessToken: boot.conversation.accessToken };
  for (const body of ["First", "Second", "Third"])
    expect((await request.post("/api/chat/messages", { data: { ...auth, body } })).status()).toBe(200);
  const first = await (await request.get("/api/chat/messages", { params: { ...auth, limit: "2" } })).json();
  expect(first.hasMore).toBeTruthy();
  expect(first.messages.map((m: any) => m.body)).toEqual(["Second", "Third"]);
  const cursor = first.messages[0];
  const older = await (await request.get("/api/chat/messages", { params: { ...auth, beforeAt: cursor.createdAt, beforeId: cursor.id, limit: "2" } })).json();
  expect(older.messages.map((m: any) => m.body)).toEqual(["First"]);
  expect((await request.get("/api/chat/messages", { params: { ...auth, beforeId: "invalid" } })).status()).toBe(400);
  await signIn(context, "admin");
  expect((await context.request.get("/api/chat/admin/messages", { params: { conversationId: auth.conversationId, beforeAt: "invalid" } })).status()).toBe(400);
});

test("客服收件箱跨页搜索和未读筛选，查询失败保留未读", async ({ request, context }) => {
  const now = Date.now();
  const conversations = Array.from({ length: 125 }, (_, i) => ({
    id: "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
    guest_session_id: "guest-" + i, user_id: null, user_name: "Visitor " + i,
    status: "open", last_message_at: new Date(now + i * 1000).toISOString(),
    admin_unread_count: i === 0 ? 1 : 0, user_unread_count: 0,
  }));
  const message = { id: "10000000-0000-4000-8000-000000000001", conversation_id: conversations[0].id,
    sender_role: "user", body: "Need help", created_at: new Date(now).toISOString() };
  await seed(request, { tables: { support_conversations: conversations, support_messages: [message] } });
  await signIn(context, "admin");
  const list = async (params: Record<string, string>) =>
    (await context.request.get("/api/chat/admin/conversations", { params })).json();
  const first = await list({ limit: "20" });
  expect(first.total).toBe(125);
  expect(first.conversations[0].id).toBe(conversations[0].id);
  expect((await list({ q: "Visitor 0", filter: "unread" })).total).toBe(1);
  expect((await list({ q: "Visitor 124" })).conversations[0].id).toBe(conversations[124].id);
  expect((await list({ offset: "20", limit: "20" })).conversations).toHaveLength(20);
  await fault(request, "GET /rest/v1/support_messages");
  const params = { conversationId: conversations[0].id, markRead: "1" };
  expect((await context.request.get("/api/chat/admin/messages", { params })).status()).toBe(500);
  expect((await state(request)).tables.support_conversations[0].admin_unread_count).toBe(1);
  const messages = await (await context.request.get("/api/chat/admin/messages", { params })).json();
  expect(messages.unreadCount).toBe(0);
  expect((await state(request)).tables.support_conversations[0].admin_unread_count).toBe(0);
  expect((await list({ filter: "unread" })).total).toBe(0);
});

test("访客逐字输入和修改邮箱时保持联系表单可用", async ({ page, request }) => {
  await page.goto("/");
  await page.locator("button.fixed").filter({ hasText: "Chat" }).click();
  await page.getByRole("button", { name: /Add contact info/ }).click();
  const email = page.getByPlaceholder("Your email");
  await email.pressSequentially("guest@example.com", { delay: 15 });
  await expect(email).toHaveValue("guest@example.com");
  await expect.poll(async () => (await state(request)).tables.support_conversations
    ?.some((row: any) => row.user_email === "guest@example.com")).toBeTruthy();
  await page.getByRole("button", { name: /Edit contact info/ }).click();
  await page.getByRole("button", { name: /Edit contact info/ }).click();
  await email.fill("updated@example.com");
  await expect.poll(async () => (await state(request)).tables.support_conversations
    ?.some((row: any) => row.user_email === "updated@example.com")).toBeTruthy();
});

test("搜索原始来源时保留服务端返回的会话", async ({ page, context, request }) => {
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "source-search-guest" } })).json();
  const auth = { conversationId: boot.conversation.id, guestSessionId: boot.conversation.guestSessionId,
    accessToken: boot.conversation.accessToken };
  expect((await request.post("/api/chat/messages", { data: { ...auth, body: "Source search question" } })).status()).toBe(200);
  const s = await state(request);
  const rows = s.tables.support_conversations.map((row: any) => ({
    ...row, source_path: "/original-page", latest_source_path: "/latest-page",
  }));
  await seed(request, { tables: { ...s.tables, support_conversations: rows } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await page.getByLabel("搜索会话").fill("/original-page");
  await expect(page.getByRole("button", { name: /Source search question/ })).toBeVisible();
  await expect(page.getByText("/latest-page", { exact: true })).toBeVisible();
});

test("窄屏客服会话优先显示消息并支持展开详情和回复", async ({ page, context, request }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  const boot = await (await request.post("/api/chat/bootstrap", { data: { guestSessionId: "layout-guest" } })).json();
  const auth = { conversationId: boot.conversation.id, guestSessionId: boot.conversation.guestSessionId, accessToken: boot.conversation.accessToken };
  await request.post("/api/chat/messages", { data: { ...auth, body: "Layout question" } });
  await signIn(context, "admin");
  await page.goto("/admin");
  await page.getByRole("button", { name: "客服聊天" }).click();
  await page.getByTestId("support-conversation").first().click();
  const thread = page.getByRole("region", { name: "会话内容" });
  const messages = thread.getByTestId("support-message-scroll");
  await expect(thread.getByText("Layout question")).toBeVisible();
  const panelBox = await thread.boundingBox();
  const messageBox = await messages.boundingBox();
  expect(panelBox!.height).toBeGreaterThan(700);
  expect(messageBox!.height).toBeGreaterThan(400);
  const details = thread.locator("details");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator("summary").click();
  await expect(details.getByText(/创建时间/)).toBeVisible();
  await details.locator("summary").click();
  const reply = thread.getByRole("textbox", { name: "客服回复" });
  const initialHeight = (await reply.boundingBox())!.height;
  await reply.fill("First line\nSecond line\nThird line");
  await expect.poll(async () => (await reply.boundingBox())!.height).toBeGreaterThan(initialHeight);
  await thread.getByRole("button", { name: "Send customer support reply" }).click();
  await expect(thread.getByText("First line", { exact: false })).toBeVisible();
  await thread.getByRole("button", { name: "返回会话列表" }).click();
  await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
});
