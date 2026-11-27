/**
 * Capture real screenshots of the running app (demo sandbox) for the landing page and docs.
 * Usage: npm start (in another terminal), then
 *   PLAYWRIGHT_CHROMIUM_PATH=… npx tsx scripts/screenshots.ts [baseUrl]
 */
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";

const base = process.argv[2] ?? "http://localhost:3000";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
mkdirSync("public/screenshots", { recursive: true });
mkdirSync("docs/screenshots", { recursive: true });

const settle = async (page: Page) => {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(600);
};

const browser = await chromium.launch({ executablePath });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
await page.goto(base);
await page.getByRole("button", { name: "Try the demo" }).first().click();
await page.waitForURL(/\/dashboard/);
await settle(page);
await page.screenshot({ path: "public/screenshots/dashboard.png" });
await page.screenshot({ path: "docs/screenshots/dashboard.png" });

await page.goto(`${base}/tasks?status=all`);
await settle(page);
await page.screenshot({ path: "docs/screenshots/tasks.png" });
await page.getByRole("link", { name: "Homework 3", exact: true }).first().click();
await settle(page);
await page.getByRole("tab", { name: /Sources/ }).click();
await page.waitForTimeout(300);
await page.screenshot({ path: "docs/screenshots/task-sources.png" });
await page.getByRole("tab", { name: /History/ }).click();
await page.waitForTimeout(300);
await page.screenshot({ path: "docs/screenshots/task-history.png" });

await page.goto(`${base}/calendar`);
await settle(page);
await page.screenshot({ path: "docs/screenshots/calendar.png" });

await page.goto(`${base}/review`);
await settle(page);
await page.screenshot({ path: "docs/screenshots/import.png" });
await page.getByRole("link", { name: /Syllabus: SAMPLE-demo101-syllabus\.pdf/ }).click();
await settle(page);
await page.screenshot({ path: "docs/screenshots/review.png" });

await page.goto(`${base}/integrations`);
await settle(page);
await page.screenshot({ path: "docs/screenshots/integrations.png" });

const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
const m = await mobile.newPage();
await m.goto(`${base}/dashboard`);
await settle(m);
await m.screenshot({ path: "docs/screenshots/mobile-dashboard.png" });

await browser.close();
console.log("✔ screenshots written to public/screenshots and docs/screenshots");
