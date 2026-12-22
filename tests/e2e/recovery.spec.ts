import { expect, test, type Page } from "@playwright/test";
import type { TaskDTO } from "../../src/lib/types";

/** Adding a task, pages that fail to load, broken links, and narrow layouts. */
async function startDemo(page: Page) {
  await page.goto("/");
  expect((await page.request.post("/api/demo", { headers: { Origin: new URL(page.url()).origin } })).ok()).toBe(true);
}
const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1200) < 768;
const named = async (page: Page, title: string) => ((await (await page.request.get("/api/tasks?status=all")).json()) as TaskDTO[]).filter((t) => t.title === title);

const PAGES = [["/today", "Today"], ["/calendar", null], ["/tasks", "All tasks"]] as const;
for (const [path, heading] of PAGES) {
  for (const opener of ["key", "button"] as const) {
    test(`add a task from ${path} with the ${opener}: type at once, one Enter, one task`, async ({ page }) => {
      test.skip(isMobile(page) && opener === "key", "keyboard flow is desktop-only");
      await startDemo(page);
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, ...(heading ? { name: heading } : {}) })).toBeVisible();
      await expect(page.locator("#main").getByRole("listitem").first().or(page.getByText("Calendar key")).first()).toBeVisible();
      const button = page.getByRole("button", { name: isMobile(page) ? "Add a task" : "Add a task (N)", exact: true });
      // Slow enough that a second Enter lands while the first is still saving.
      await page.route("**/api/tasks", async (route) => {
        if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 400));
        await route.continue();
      });
      if (opener === "key") await page.keyboard.press("n");
      else await button.click();
      const dialog = page.getByRole("dialog", { name: "Add a task" });
      await expect(dialog.getByRole("textbox", { name: "Add a task" })).toBeFocused();
      const title = `Focus ${path.length}${opener}`; // no words the parser reads as a date
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status").filter({ hasText: `Added “${title}”` })).toBeVisible();
      await expect(dialog).toHaveCount(0);
      if (opener === "button") await expect(button).toBeFocused();
      else await expect(page.locator("body")).toBeFocused();
      await page.waitForTimeout(600);
      expect(await named(page, title)).toHaveLength(1);
    });
  }
}

const LOADS = [["/upcoming", "/api/tasks?"], ["/calendar", "/api/tasks?"], ["/tasks", "/api/tasks?"], ["/review", "/api/imports"], ["/notifications", "/api/notifications"], ["/sources", "/api/integrations"], ["/chats", "/api/chats"]] as const;
test("a page that can't load says so plainly and loads on Try again", async ({ page }) => {
  await startDemo(page);
  for (const [path, api] of LOADS) {
    let mode: "drop" | "500" | "ok" = "drop";
    const match = (url: URL) => url.pathname + (url.search ? "?" : "") === api || (url.pathname + url.search).startsWith(api) && url.pathname === api.replace("?", "");
    await page.route(match, (route) => mode === "ok" ? route.continue() : mode === "drop" ? route.abort() : route.fulfill({ status: 500, contentType: "text/html", body: "<h1>Internal</h1>" }));
    await page.goto(path);
    const alert = page.locator("#main").getByRole("alert");
    await expect(alert, path).toContainText("Couldn’t connect. Check your connection.");
    mode = "500";
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(alert, path).toContainText("Couldn’t load");
    await expect(page.getByText(/Failed to fetch|Request failed|Internal/)).toHaveCount(0);
    mode = "ok";
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(alert, path).toHaveCount(0);
    await page.unroute(match);
  }
});

test("a page still recovers by itself", async ({ page }) => {
  await startDemo(page);
  let down = true;
  await page.route("**/api/tasks?*", (route) => down ? route.abort() : route.continue());
  await page.goto("/upcoming");
  await expect(page.locator("#main").getByRole("alert")).toBeVisible();
  down = false;
  await expect(page.locator("#main").getByRole("alert")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator("[data-task-id]").first()).toBeVisible();
});

test("broken links lead back into the app and never cause a server error", async ({ page }) => {
  await startDemo(page);
  const missing = "00000000-0000-4000-8000-000000000000";
  for (const id of ["nope", "%27", "123", missing]) {
    for (const [path, name] of [[`/courses/${id}`, "Upcoming"], [`/review/${id}`, "Review"], [`/chats/${id}`, "Class chats"]] as const) {
      await page.goto(path);
      await expect(page.locator("#main").getByRole("link", { name, exact: true }).last(), path).toBeVisible();
    }
    for (const path of [`/api/tasks/${id}`, `/api/imports/${id}`, `/api/integrations/${id}/log`, `/api/chats/${id}`, `/api/chats/course/${id}`]) {
      expect((await page.request.get(path)).status(), path).toBeLessThan(500);
    }
    for (const path of [`/api/tasks/${id}`, `/api/courses/${id}`, `/api/terms/${id}`]) {
      expect((await page.request.patch(path, { headers: { Origin: new URL(page.url()).origin }, data: {} })).status(), path).toBeLessThan(500);
    }
    expect((await page.request.get(`/api/calendar/${id}`)).status()).toBeLessThan(500);
    expect((await page.request.get(`/api/tasks?course=${id}`)).status()).toBeLessThan(500);
  }
  await page.goto("/tasks?task=nope");
  await expect(page.getByRole("heading", { level: 1, name: "All tasks" })).toBeAttached();
  const response = await page.goto("/no/such/page");
  expect(response!.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(/\/(today)?$/);
});

test("filters fit a narrow phone without cutting off a label", async ({ page }) => {
  test.skip(!isMobile(page), "narrow layout");
  await startDemo(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["/tasks", "/upcoming", "/calendar"]) {
      await page.goto(path);
      const group = page.locator("#main").getByRole("radiogroup").first();
      await expect(group).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} ${width}`).toBeLessThanOrEqual(0);
      const bad = await group.getByRole("radio").evaluateAll((all) => all.filter((b) => {
        const r = b.getBoundingClientRect();
        return b.scrollWidth > b.clientWidth + 1 || r.left < 0 || r.right > innerWidth || r.height > 48;
      }).map((b) => b.textContent));
      expect(bad, `${path} ${width}`).toEqual([]);
    }
  }
});
