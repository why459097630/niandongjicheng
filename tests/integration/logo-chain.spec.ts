import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { reset, signIn, state } from "../fixtures/integration";

test("Web 生成的商户图标经云端存储后可在 PWA 安装页读取", async ({ page, context, request }) => {
  await reset(request);
  await signIn(context, "alice");
  const logo = await sharp({ create: { width: 512, height: 512, channels: 3,
    background: { r: 45, g: 90, b: 180 } } }).png({ palette: true }).toBuffer();
  await page.goto("/builder");
  await page.getByPlaceholder("Enter app name").fill("Logo Chain Studio");
  await page.getByPlaceholder("Enter admin password").fill("password123");
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: logo });
  await expect(page.getByText("Crop your Customer Hub icon")).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Use this icon" }).click();
  await expect(page.getByText("Cropped icon ready")).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: "Generate customer hub" }).click();
  await expect(page).toHaveURL(/\/result\?runId=/, { timeout: 30000 });
  const cloud = await state(request);
  const profile = cloud.cloud.store_pwa_profiles[0];
  expect(profile.store_id).toBe("store_000001");

  const pwa = await context.newPage();
  await pwa.goto("http://127.0.0.1:3202/pwa/" + profile.store_id, { waitUntil: "domcontentloaded" });
  const link = pwa.locator('link[rel="manifest"]');
  await expect(link).toHaveAttribute("href", /\/pwa\/store_000001\/manifest.webmanifest$/);
  const manifest = await (await request.get("http://127.0.0.1:3202/pwa/" + profile.store_id + "/manifest.webmanifest")).json();
  expect(manifest.icons).toHaveLength(4);
  for (const icon of manifest.icons as { src: string; sizes: string; purpose: string }[]) {
    const dimensions = await pwa.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, icon.src);
    const size = Number(icon.sizes.split("x")[0]);
    expect(dimensions).toEqual([size, size]);
    const response = await request.get("http://127.0.0.1:3202" + icon.src);
    expect(response.ok()).toBeTruthy();
    const bytes = await response.body();
    expect(bytes.length).toBeLessThan(size === 512 ? 150 * 1024 : 40 * 1024);
    if (icon.purpose === "maskable") {
      const corner = await sharp(bytes).extract({ left: 0, top: 0, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
      expect([...corner]).toEqual([255, 255, 255, 255]);
    }
  }
  await pwa.close();
});
