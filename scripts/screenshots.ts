// Capture the landing-page assets from an isolated, fictional demo session.
import { mkdirSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const baseURL = process.argv[2] ?? "http://localhost:3000";
const directory = "public/screenshots/landing";
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH });
try {
  for (const colorScheme of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ baseURL, colorScheme, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: "Try the demo" }).first().click();
    await expect(page.getByText("Exams ahead")).toBeVisible();
    const capture = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: directory + "/" + name + "-" + colorScheme + ".png", animations: "disabled" });
    };
    await capture("today");
    await page.goto("/tasks?status=all");
    await page.getByText("Homework 3", { exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /Sources/ })).toBeVisible();
    await capture("inspector");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/today");
    await expect(page.locator("li[data-task-id]").first()).toBeVisible();
    await capture("mobile-today");
    await page.goto("/calendar");
    await expect(page.getByRole("button", { name: /: [1-9] items?$/ }).first()).toBeVisible();
    await capture("mobile-calendar");
    await ctx.close();
  }
} finally {
  await browser.close();
}
