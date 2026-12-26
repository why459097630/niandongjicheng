import { test, expect } from "@playwright/test";

test("首页导航在平板分行、桌面同行且控件不重叠", async ({ page }) => {
  await page.goto("/");
  const header = page.locator("header").first();
  const brand = header.getByRole("link", { name: "Go to home page" });
  const nav = header.getByRole("navigation");
  const auth = header.getByRole("button", { name: /Sign in|Account/ }).first();
  for (const width of [320, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(brand).toBeVisible();
    await expect(auth).toBeVisible();
    const [brandBox, authBox] = await Promise.all([brand.boundingBox(), auth.boundingBox()]);
    expect(brandBox!.x + brandBox!.width).toBeLessThanOrEqual(authBox!.x);
    if (width < 768) {
      await expect(nav).toBeHidden();
    } else {
      await expect(nav).toBeVisible();
      const navBox = (await nav.boundingBox())!;
      if (width < 1024) expect(navBox.y).toBeGreaterThan(brandBox!.y + brandBox!.height);
      else expect(Math.abs(navBox.y + navBox.height / 2 - brandBox!.y - brandBox!.height / 2)).toBeLessThan(3);
    }
  }
});
