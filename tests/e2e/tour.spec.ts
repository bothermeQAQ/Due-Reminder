import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test as base, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createPgDb, schema as s } from "../../src/server/db/client";
import { randomToken, sha256 } from "../../src/server/security/crypto";
import { localTargets } from "../helpers/e2e";

/** A verified student out of setup who hasn't seen the tour; `school` gives them class chats, `task` something due. */
const test = base.extend<{ newcomer: (o?: { school?: boolean; task?: boolean; seen?: boolean }) => Promise<{ seen: () => Promise<boolean> }> }>({
  newcomer: async ({ page }, provide) => {
    const dbURL = process.env.E2E_CHAT_DB_URL;
    test.skip(!dbURL, "Set E2E_CHAT_DB_URL and E2E_BASE_URL for the local tour tests.");
    const { origin, connection } = localTargets(process.env.E2E_BASE_URL, dbURL!);
    const { db, pool } = createPgDb(connection);
    const id = randomUUID();
    const domain = `tour-${id.slice(0, 8)}.example.edu`;
    await provide(async ({ school = true, task = true, seen = false } = {}) => {
      const now = new Date();
      const token = randomToken();
      await db.insert(s.users).values({ id, email: `new@${domain}`, name: "Jo", emailVerifiedAt: now });
      await db.insert(s.userSettings).values({ userId: id, onboardedAt: now, aiDecisionAt: now, tourWebSeenAt: seen ? now : null });
      await db.insert(s.sessions).values({ id: sha256(token), userId: id, expiresAt: new Date(now.getTime() + 86_400_000) });
      if (school) await db.insert(s.chatInstitutions).values({ id, name: `Tour University ${id.slice(0, 8)}`, emailDomains: [domain] });
      await page.context().addCookies([{ name: "dr_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
      if (task) expect((await page.request.post("/api/tasks", { headers: { Origin: origin }, data: { title: "Reading response", dueAt: new Date(now.getTime() + 2 * 86_400_000).toISOString() } })).ok()).toBe(true);
      return { seen: async () => !!(await db.select().from(s.userSettings).where(eq(s.userSettings.userId, id)))[0].tourWebSeenAt };
    });
    await db.delete(s.users).where(eq(s.users.id, id));
    await db.delete(s.chatInstitutions).where(eq(s.chatInstitutions.id, id));
    await pool.end();
  },
});

const bubble = (page: Page) => page.locator(".dr-tour");
const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1200) < 1024;
const next = (page: Page) => bubble(page).getByRole("button", { name: "Next" }).click();
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_TOUR_SHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(dir, `${name}.png`) });
}
/** The bubble is on screen and beside what it describes, not over it. */
async function expectPlaced(page: Page, target: string) {
  await expect(async () => {
    const b = (await bubble(page).boundingBox())!;
    const t = (await page.locator(`[data-tour="${target}"]`).boundingBox())!;
    const v = page.viewportSize()!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(v.width);
    expect(b.y + b.height).toBeLessThanOrEqual(v.height);
    expect(b.x + b.width <= t.x || t.x + t.width <= b.x || b.y + b.height <= t.y || t.y + t.height <= b.y).toBe(true);
  }).toPass({ timeout: 5000 });
}

test("the tour runs once on Today, a step at a time, and isn't shown again", async ({ page, newcomer }, info) => {
  const account = await newcomer();
  await page.goto("/upcoming");
  await expect(page.getByRole("heading", { level: 1, name: "Upcoming" })).toBeVisible();
  await expect(bubble(page)).toHaveCount(0);
  await page.goto("/today");
  const steps = isMobile(page)
    ? [["add", "Add a task in one line"], ["copy", "Copy for AI"], ["more", "More"]]
    : [["add", "Add a task in one line"], ["sources", "Sources"], ["review", "Review"], ["copy", "Copy for AI"], ["chats", "Class chats"]];
  for (const [i, [target, title]] of steps.entries()) {
    await expect(bubble(page).getByText(title, { exact: true })).toBeVisible();
    await expect(bubble(page).getByText(`${i + 1} of ${steps.length}`)).toBeVisible();
    await expect(bubble(page).getByRole("button", { name: "Back" })).toHaveCount(i ? 1 : 0);
    await expectPlaced(page, target);
    await shot(page, `${info.project.name}-${i + 1}-${target}`);
    if (i < steps.length - 1) await next(page);
  }
  if (isMobile(page)) for (const name of ["Sources", "Review", "Class chats"]) await expect(bubble(page).getByText(name, { exact: true })).toBeVisible();
  await bubble(page).getByRole("button", { name: "Back" }).click();
  await expect(bubble(page).getByText(`${steps.length - 1} of ${steps.length}`)).toBeVisible();
  expect(await account.seen()).toBe(false);
  await next(page);
  await bubble(page).getByRole("button", { name: "Done" }).click();
  await expect(bubble(page)).toHaveCount(0);
  await expect.poll(account.seen).toBe(true);
  await page.reload();
  await expect(page.getByText("Reading response").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(bubble(page)).toHaveCount(0);
});

test("the tour can be left with Skip or Escape, and page shortcuts wait behind it", async ({ page, newcomer }) => {
  test.skip(isMobile(page), "keyboard");
  const account = await newcomer();
  await page.goto("/today");
  await expect(bubble(page)).toBeVisible();
  await page.keyboard.press("n");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Add a task", exact: true })).toHaveCount(0);
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(1);
  // Tab stays in the bubble.
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest(".dr-tour"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(bubble(page)).toHaveCount(0);
  await expect.poll(account.seen).toBe(true);
  await page.keyboard.press("n");
  await expect(page.getByRole("dialog", { name: "Add a task", exact: true })).toBeVisible();
});

test("an empty account isn't told about copying, nor one without chats about chats", async ({ page, newcomer }) => {
  await newcomer({ school: false, task: false });
  await page.goto("/today");
  await expect(bubble(page).getByText(isMobile(page) ? "1 of 2" : "1 of 3")).toBeVisible();
  await next(page);
  if (!isMobile(page)) await next(page);
  await expect(bubble(page).getByText(isMobile(page) ? "Sources" : "Review", { exact: true })).toBeVisible();
  await expect(bubble(page).getByText("Class chats")).toHaveCount(0);
  await expect(bubble(page).getByRole("button", { name: "Done" })).toBeVisible();
});

test("the tour waits for a task being typed, and starts again where the layout changes", async ({ page, newcomer }) => {
  test.skip(isMobile(page), "resizes a desktop window");
  await newcomer();
  // Held back until the student is typing.
  await page.route("**/api/chats", async (route) => {
    await expect(page.getByRole("textbox", { name: "Add a task" })).toBeFocused();
    await route.continue();
  });
  await page.goto("/today");
  await page.getByRole("textbox", { name: "Add a task" }).click();
  await page.waitForTimeout(2000);
  await expect(bubble(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(bubble(page).getByText("1 of 5")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(bubble(page).getByText("1 of 3")).toBeVisible();
  await expectPlaced(page, "add");
});

test("a tour that loads slowly doesn't interrupt what the student has started since", async ({ page, newcomer }) => {
  await newcomer();
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let asked = false;
  await page.route("**/_next/static/**/*.js*", async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes("driver-popover-next-btn")) {
      asked = true;
      await held;
    }
    await route.fulfill({ response });
  });
  await page.goto("/today");
  await expect.poll(() => asked).toBe(true);
  const line = page.locator("#main").getByRole("textbox", { name: "Add a task" });
  await line.click();
  await line.pressSequentially("HW 5");
  release();
  await page.waitForTimeout(1500);
  await expect(bubble(page)).toHaveCount(0);
  await expect(line).toBeFocused();
  await page.keyboard.press("Escape");
  // The same with a dialog open.
  await page.getByRole("button", { name: /^Add a task/ }).filter({ visible: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Add a task" })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(bubble(page)).toHaveCount(0);
  await page.getByRole("dialog", { name: "Add a task" }).getByRole("button", { name: "Close" }).click();
  await expect(bubble(page)).toBeVisible();
});

test("on a short screen every step's buttons can still be reached", async ({ page, newcomer }) => {
  await page.setViewportSize({ width: 568, height: 220 });
  await newcomer();
  await page.goto("/today");
  for (const n of [1, 2, 3]) {
    await expect(bubble(page).getByText(`${n} of 3`)).toBeVisible();
    const button = bubble(page).getByRole("button", { name: n < 3 ? "Next" : "Done" });
    await expect(async () => {
      const b = (await bubble(page).boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height).toBeLessThanOrEqual(220);
    }).toPass({ timeout: 5000 });
    if (n === 3) {
      await bubble(page).getByText("Classmates in the same course").scrollIntoViewIfNeeded();
      await expect(bubble(page).getByText("Classmates in the same course")).toBeInViewport();
      await shot(page, `${test.info().project.name}-short`);
    }
    await button.click();
  }
  await expect(bubble(page)).toHaveCount(0);
});

test("leaving Today during the tour ends it", async ({ page, newcomer }) => {
  const account = await newcomer();
  await page.goto("/upcoming");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today", exact: true }).filter({ visible: true }).first().click();
  await expect(bubble(page)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Upcoming" })).toBeVisible();
  await expect(bubble(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveClass(/driver-active/);
  await expect.poll(account.seen).toBe(true);
});

test("someone who has seen it isn't interrupted and can replay it from Settings", async ({ page, newcomer }) => {
  await newcomer({ seen: true });
  await page.goto("/today");
  await expect(page.getByText("Reading response").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(bubble(page)).toHaveCount(0);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Replay tour" }).click();
  await expect(page).toHaveURL(/\/today/);
  await expect(bubble(page).getByText("Add a task in one line")).toBeVisible();
  await bubble(page).getByRole("button", { name: "Skip tour" }).click();
  await expect(bubble(page)).toHaveCount(0);
});
