// Capture landing-page assets from isolated, fictional demo sessions.
import { mkdirSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const baseURL = process.argv[2] ?? "http://localhost:3000";
const directory = "public/screenshots/landing";
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
try {
  for (const colorScheme of ["light", "dark"] as const) {
    for (const mobile of [false, true]) {
      const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
      const ctx = await browser.newContext({ baseURL, colorScheme, viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      if (colorScheme === "dark") await ctx.addInitScript(() => localStorage.setItem("dr-theme", "dark"));
      const page = await ctx.newPage();
      const capture = async (name: string) => {
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: `${directory}/${name}-${colorScheme}.png`,
          animations: "disabled",
          style: "nextjs-portal { display: none !important; }",
        });
      };
      await page.goto("/");
      expect((await page.request.post("/api/demo", { headers: { Origin: new URL(page.url()).origin } })).ok()).toBe(true);
      await page.goto("/today");
      await expect(page.locator("li[data-task-id]").first()).toBeVisible();
      await capture(mobile ? "mobile-today" : "today");
      if (mobile) {
        await page.goto("/calendar");
        await expect(page.locator("li[data-task-id]").first()).toBeVisible();
        await capture("mobile-calendar");
      } else {
        await page.goto("/tasks?status=all");
        await page.getByText("Homework 3", { exact: true }).first().click();
        await expect(page.getByRole("tab", { name: /Sources/ })).toBeVisible();
        await capture("inspector");
      }
      await ctx.close();
    }
  }
  // Capture the landing after its embedded phone images have been refreshed.
  for (const mobile of [false, true]) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const ctx = await browser.newContext({ baseURL, colorScheme: "dark", viewport, isMobile: mobile, hasTouch: mobile });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.evaluate(async () => {
      document.querySelectorAll("img").forEach(image => { image.loading = "eager"; });
      await Promise.all(Array.from(document.images, image => image.decode()));
      await document.fonts.ready;
    });
    await page.screenshot({ path: `${directory}/landing-${mobile ? "mobile" : "desktop"}-light.png`, fullPage: true, animations: "disabled" });
    await ctx.close();
  }
} finally {
  await browser.close();
}
