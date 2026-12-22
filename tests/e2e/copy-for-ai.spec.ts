import { expect, test, type Page } from "@playwright/test";
import { promptForAI, type AIScope } from "../../src/lib/copy-for-ai";
import type { TaskDTO } from "../../src/lib/types";

/** Copy for AI on the web: the prompt lands on the clipboard, and a refused copy says so. */

async function startDemo(page: Page) {
  await page.goto("/");
  expect((await page.request.post("/api/demo", { headers: { Origin: new URL(page.url()).origin } })).ok()).toBe(true);
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1200) < 768;
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
/** The listed items: every "- " line after the time zone (rules come before it). */
const items = (text: string) => (text.includes("Time zone: ") ? text.slice(text.indexOf("Time zone: ")) : "").split("\n").filter((l) => l.startsWith("- "));
const openTasks = (page: Page) => page.request.get("/api/tasks?status=open&sort=due_asc").then((r) => r.json() as Promise<TaskDTO[]>);
/** What the page should have copied: the shared module run on the same server data. */
async function expected(page: Page, scope: AIScope) {
  const [tasks, me] = await Promise.all([openTasks(page), page.request.get("/api/auth/me").then((r) => r.json() as Promise<{ timezone: string }>)]);
  return promptForAI(tasks, scope, me.timezone, Date.now());
}

test.beforeEach(async ({ context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(baseURL ?? "http://localhost:3000").origin });
});

test("Today copies every open task as one prompt", async ({ page }) => {
  await startDemo(page);
  await page.getByRole("button", { name: "Copy for AI" }).click();
  const menu = page.getByRole("menu", { name: "Copy for AI" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Today", "Today + next 7 days", "All open tasks"]);
  await expect(menu.getByRole("menuitem", { name: "All open tasks" })).toBeEnabled();
  if (process.env.E2E_COPY_SHOTS) {
    await page.screenshot({ path: process.env.E2E_COPY_SHOTS + (isMobile(page) ? "/web-mobile.png" : "/web-desktop.png"), animations: "disabled" });
  }
  await menu.getByRole("menuitem", { name: "All open tasks" }).click();
  const status = page.getByRole("status").filter({ hasText: /^Copied \d+ tasks?$/ });
  await expect(status).toBeVisible();
  const copied = Number((await status.textContent())!.match(/\d+/)![0]);

  const text = await clipboard(page);
  expect(text.startsWith("Please add the following academic deadlines and exams to my schedule.")).toBe(true);
  expect(text).toMatch(/^Time zone: \S+$/m);
  // The page copies exactly what the shared module builds from the saved tasks, every item counted.
  const want = await expected(page, { kind: "open" });
  expect(text).toBe(want!.text);
  expect(items(text)).toHaveLength(copied);
  expect(copied).toBe(want!.count);
  // Nothing private comes along.
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  expect(text).not.toMatch(/https?:\/\//);
});

test("a task's menu copies that task only", async ({ page }) => {
  await startDemo(page);
  const task = (await openTasks(page)).find((t) => t.course)!;
  await page.goto(`/tasks?task=${task.id}`);
  const name = new RegExp(`Task: ${task.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  const panel = isMobile(page) ? page.getByRole("dialog", { name }) : page.getByRole("complementary", { name });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Copy for AI" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied 1 task" })).toBeVisible();
  const listed = items(await clipboard(page));
  expect(listed).toHaveLength(1);
  expect(listed[0].startsWith(`- "[${task.course!.code}] ${task.title}" | `)).toBe(true);
});

test("a course page copies that course", async ({ page }) => {
  await startDemo(page);
  const open = await openTasks(page);
  const course = open.find((t) => t.course)!.course!;
  await page.goto(`/courses/${course.id}`);
  await page.getByRole("button", { name: "Copy for AI" }).click();
  const want = (await expected(page, { kind: "course", id: course.id }))!;
  await expect(page.getByRole("status").filter({ hasText: want.count === 1 ? "Copied 1 task" : `Copied ${want.count} tasks` })).toBeVisible();
  const text = await clipboard(page);
  expect(text).toBe(want.text);
  const listed = items(text);
  expect(listed).toHaveLength(want.count);
  for (const line of listed) expect(line.startsWith(`- "[${course.code}] `)).toBe(true);
});

test("a refused copy says so", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) }, configurable: true });
    document.execCommand = () => false;
  });
  await startDemo(page);
  await page.getByRole("button", { name: "Copy for AI" }).click();
  await page.getByRole("menuitem", { name: "All open tasks" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t copy" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Copied/ })).toHaveCount(0);
});

test("retry a failed task load and copy without leaving Today", async ({ page }) => {
  let fail = true;
  await page.route("**/api/tasks?status=open&sort=due_asc", async (route) => {
    if (fail) return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    return route.continue();
  });
  await startDemo(page);
  const trigger = page.getByRole("button", { name: "Copy for AI" });
  await trigger.click();
  const retry = page.getByRole("menuitem", { name: "Retry loading tasks" });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await trigger.click();
  await page.getByRole("menuitem", { name: "All open tasks" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Copied/ })).toBeVisible();
  expect(await clipboard(page)).toBe((await expected(page, { kind: "open" }))!.text);
});

test("a restricted clipboard falls back to text copy on Upcoming", async ({ page }) => {
  await startDemo(page);
  await page.goto("/upcoming");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      get() { throw new DOMException("Unavailable", "SecurityError"); },
      configurable: true,
    });
  });
  await page.getByRole("button", { name: "Copy for AI" }).click();
  await page.getByRole("menuitem", { name: "Today + next 7 days" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Copied/ })).toBeVisible();
  await page.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  expect(await clipboard(page)).toBe((await expected(page, { kind: "next7" }))!.text);
  await expect(page.locator('textarea[aria-hidden="true"][readonly]')).toHaveCount(0);
});

test("renaming a task never copies its old title or the new private link", async ({ page }) => {
  await startDemo(page);
  const task = (await openTasks(page)).find((t) => t.course)!;
  await page.goto('/tasks?task=' + task.id);
  const panel = page.getByRole(isMobile(page) ? "dialog" : "complementary", { name: /^Task: / });
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/" + task.id, async (route) => {
    if (route.request().method() === "PATCH") await ready;
    await route.continue();
  });
  await panel.getByRole("textbox", { name: "Title", exact: true }).fill("New lab https://example.edu/x?token=private");
  await panel.getByRole("button", { name: "More" }).click();
  const copy = page.getByRole("menuitem", { name: "Copy for AI" });
  try {
    await expect(copy).toBeDisabled();
  } finally {
    release();
  }
  await copy.click();
  await expect(page.getByRole("status").filter({ hasText: "Copied 1 task" })).toBeVisible();
  const text = await clipboard(page);
  expect(items(text)).toHaveLength(1);
  expect(text).toContain("New lab [redacted]");
  expect(text).not.toContain("private");
});

test("Today waits for a pending completion before copying the list", async ({ page }) => {
  await startDemo(page);
  const trigger = page.getByRole("button", { name: "Copy for AI" });
  const all = page.getByRole("menuitem", { name: "All open tasks" });
  await trigger.click();
  await expect(all).toBeEnabled();
  await page.keyboard.press("Escape");
  const before = await expected(page, { kind: "open" });
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/tasks/bulk", async (route) => {
    await ready;
    await route.continue();
  });
  const sent = page.waitForRequest("**/api/tasks/bulk");
  await page.getByRole("region", { name: "Today" }).getByRole("button", { name: /^Mark “.+” done$/ }).first().click();
  await sent;
  try {
    await trigger.click();
    await expect(all).toBeDisabled();
  } finally {
    release();
  }
  await all.click();
  await expect(page.getByRole("status").filter({ hasText: /^Copied/ })).toBeVisible();
  const after = await expected(page, { kind: "open" });
  expect(after!.count).toBe(before!.count - 1);
  expect(await clipboard(page)).toBe(after!.text);
});

test("the calendar copies the dates it shows, in month, week and agenda", async ({ page }) => {
  await startDemo(page);
  const add = async (title: string, dueAt: string) =>
    expect((await page.request.post("/api/tasks", { headers: { Origin: new URL(page.url()).origin }, data: { title, type: "assignment", dueAt, allDay: false, dateStatus: "confirmed" } })).ok()).toBe(true);
  // Both are near midnight on the edge of the month in the student's zone.
  const zone = (await (await page.request.get("/api/auth/me")).json()).timezone as string;
  const { DateTime } = await import("luxon");
  const month = DateTime.now().setZone(zone).plus({ months: 2 }).startOf("month");
  await add("Edge inside", month.endOf("month").minus({ minutes: 5 }).toUTC().toISO()!);
  await add("Edge outside", month.plus({ months: 1, minutes: 5 }).toUTC().toISO()!);
  await page.goto("/calendar");
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Next (→)" }).click();
  await expect(page.getByRole("heading", { level: 1, name: month.toFormat("LLLL yyyy") })).toBeVisible();

  const copy = async (scope: AIScope, label: RegExp) => {
    await page.getByRole("button", { name: "Copy for AI" }).click();
    const item = page.getByRole("menu", { name: "Copy for AI" }).getByRole("menuitem").first();
    await expect(item).toHaveText(label);
    await expect(item).toBeEnabled();
    await item.click();
    const want = await expected(page, scope);
    await expect(page.getByRole("status").filter({ hasText: want ? /^Copied/ : "Nothing to copy" }).last()).toBeVisible();
    if (want) expect(await clipboard(page)).toBe(want.text);
    return want?.text ?? "";
  };
  const shown = `${month.toFormat("LLL d")} – ${month.endOf("month").toFormat("d")}`;
  const text = await copy({ kind: "range", from: month.toISODate()!, to: month.endOf("month").toISODate()! }, new RegExp(`^${shown}$`));
  expect(text).toContain("Edge inside");
  expect(text).not.toContain("Edge outside");

  for (const view of ["Week", "Agenda"]) {
    await page.getByRole("radio", { name: view }).click();
    await page.getByRole("button", { name: "Copy for AI" }).click();
    await expect(page.getByRole("menu", { name: "Copy for AI" }).getByRole("menuitem")).toHaveText([/^\w{3} \d+ – (\w{3} )?\d+/, "Today + next 7 days", "All open tasks"]);
    await page.keyboard.press("Escape");
  }
});
