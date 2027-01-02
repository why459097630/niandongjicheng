import { test, expect } from "@playwright/test";

const site = "https://www.thinkitdoneapp.com";
const publicPaths = ["/", "/builder", "/privacy", "/terms", "/refund", "/trust"];
const privatePaths = ["/admin", "/history", "/renew-cloud", "/generating", "/result", "/app-download/test-run"];

test("公开页面提供独立的标准网址与分享信息", async ({ request }) => {
  for (const path of publicPaths) {
    const response = await request.get(path);
    expect(response.ok(), path).toBeTruthy();
    const html = await response.text();
    expect(html, path).toContain(`rel="canonical" href="${site}${path === "/" ? "" : path}"`);
    expect(html, path).toContain('property="og:title"');
    expect(html, path).toContain('name="description"');
    expect(html, path).not.toMatch(/name="robots" content="[^"]*noindex/);
  }
});

test("流程页面不允许索引，重定向不进入站点地图", async ({ request }) => {
  for (const path of privatePaths) {
    const response = await request.get(path);
    expect(response.ok(), path).toBeTruthy();
    expect(await response.text(), path).toMatch(/name="robots" content="[^"]*noindex/);
  }
  const checkout = await request.get("/checkout", { maxRedirects: 0 });
  expect(checkout.status()).toBe(307);
  expect(checkout.headers().location).toContain("/builder");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]);
  expect(urls).toEqual(publicPaths.map(path => site + path));
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain(`Sitemap: ${site}/sitemap.xml`);
  expect(robots).toContain("Disallow: /api/");
});

test("访客从首页进入 Builder 并查看政策页面", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Think it Done | Booking & Customer Hub for Local Businesses");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Online bookings");
  const schema = await page.locator('script[type="application/ld+json"]').textContent();
  expect(JSON.parse(schema || "{}")).toMatchObject({
    "@type": "SoftwareApplication",
    name: "Think it Done",
    url: site,
  });
  await page.getByRole("button", { name: "Enter Builder" }).first().click();
  await expect(page).toHaveURL(/\/builder$/);
  await expect(page).toHaveTitle("Customer Hub Builder | Think it Done");
  await page.goBack();
  await page.getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await expect(page).toHaveTitle("Privacy Policy | Think it Done");
});
