import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { reset, signIn, state } from "../fixtures/integration";

test("商家裁剪并生成 Logo 后，各用途图片尺寸和安全区正确", async ({ page, context, request }) => {
  await reset(request);
  await signIn(context, "alice");
  const logo = await sharp({ create: { width: 512, height: 512, channels: 4,
    background: { r: 45, g: 90, b: 180, alpha: 1 } } }).png({ palette: true }).toBuffer();
  await page.goto("/builder");
  await page.getByPlaceholder("Enter app name").fill("Logo Test Studio");
  await page.getByPlaceholder("Enter admin password").fill("password123");
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: logo });
  await expect(page.getByText("Crop your Customer Hub icon")).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page).toHaveURL(/\/result\?runId=/, { timeout: 30000 });
  const data = await state(request);
  const profile = data.cloud.store_pwa_profiles[0];
  expect(profile.store_id).toBe("store_000001");
  expect(profile.source_icon_url).toContain("/pwa-source-icons/");
  const objects = data.objects as Record<string, { bytes: string }>;
  const image = (name: string) => Buffer.from(objects["store-images/store_000001/" + name].bytes, "base64");
  expect(image("display-logo.png").equals(image("pwa-icon-512.png"))).toBeTruthy();
  for (const [name, size] of [["display-logo.png", 512], ["pwa-icon-192.png", 192],
    ["pwa-icon-512.png", 512], ["pwa-maskable-192.png", 192], ["pwa-maskable-512.png", 512],
    ["apple-touch-icon.png", 180]] as const) {
    const bytes = image(name);
    const meta = await sharp(bytes).metadata();
    expect([meta.width, meta.height]).toEqual([size, size]);
    expect(bytes.length).toBeLessThan(size === 512 ? 150 * 1024 : 40 * 1024);
    if (name.includes("maskable")) {
      const pixel = await sharp(bytes).extract({ left: 0, top: 0, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
      expect([...pixel]).toEqual([255, 255, 255, 255]);
    }
  }
  expect(profile.icon_512_url).toContain("/store_000001/pwa-icon-512.png");
  expect(profile.maskable_512_url).toContain("/store_000001/pwa-maskable-512.png");
});
