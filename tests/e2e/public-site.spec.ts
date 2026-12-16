import { test, expect } from "@playwright/test";

test("public search results expose only the four public pages", async ({ page, request }) => {
  const map = await request.get("/sitemap.xml");
  expect(map.ok()).toBe(true);
  const urls = [...(await map.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]));
  expect(urls.map(u => u.pathname).sort()).toEqual(["/", "/guides/canvas-and-syllabus", "/privacy", "/support"]);
  const rules = await (await request.get("/robots.txt")).text();
  expect(rules).toContain("Disallow: /api/");
  expect(rules).toContain("Sitemap: " + urls[0].origin + "/sitemap.xml");
  for (const url of urls) {
    expect(url.protocol).toBe("https:");
    await page.goto(url.pathname + "?from=test");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", url.href);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", url.href);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /^index, follow$/);
  }
  for (const path of ["/login", "/signup", "/forgot", "/reset", "/verify"]) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  }
  expect((await request.get("/api/health")).headers()["x-robots-tag"]).toContain("noindex");
});

test("a visitor can check a sample conflict and fill out the offline worksheet on a narrow phone", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
  expect(schema).toMatchObject({ "@type": "SoftwareApplication", name: "Due Reminder", offers: { price: "0" } });
  await expect(page.locator(".hero-actions a").last()).toHaveAttribute("href", schema.downloadUrl);
  await page.getByRole("link", { name: "Try the sample" }).click();
  await page.locator("#agenda").getByRole("button", { name: "Problem Set 5", exact: true }).click();
  await expect(page.locator("#agenda")).toContainText("Originally due");
  await page.getByRole("link", { name: /How to check Canvas/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("against a syllabus");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const sheet = page.getByRole("link", { name: "Download the free worksheet" });
  await expect(sheet).toHaveAttribute("download", "");
  const target = await sheet.getAttribute("href");
  const response = await page.goto(target!);
  expect(response?.ok()).toBe(true);
  expect(await page.locator("script, form, [src]").count()).toBe(0);
  await context.setOffline(true);
  const entry = page.getByRole("textbox", { name: "Assignment 1 name" });
  await entry.fill("Problem Set 5");
  await expect(entry).toHaveText("Problem Set 5");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
