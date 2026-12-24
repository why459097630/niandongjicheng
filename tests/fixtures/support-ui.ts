import type { Page } from "@playwright/test";

export async function openFirstSupportConversation(page: Page) {
  if ((page.viewportSize()?.width ?? 1024) < 1024) {
    await page.getByTestId("support-conversation").first().click();
  }
}

export async function showSupportList(page: Page) {
  const back = page.getByRole("button", { name: "返回会话列表" });
  if (await back.isVisible()) await back.click();
}
