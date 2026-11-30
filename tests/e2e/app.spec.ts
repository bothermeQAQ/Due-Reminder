import { expect, test, type Page } from "@playwright/test";

/** Every test gets its own isolated demo sandbox (fictional DEMO courses parsed by the real engine). */
async function startDemo(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Try the demo" }).first().click();
  await expect(page).toHaveURL(/\/today/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1200) < 768;

test("Today answers what's overdue, due today and coming up — with exams and changes in the margin", async ({ page }) => {
  await startDemo(page);
  await expect(page.getByText("You’re in the demo")).toBeVisible();
  await expect(page.getByRole("region", { name: "Overdue" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Exams ahead" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Changed this week" })).toBeVisible();
  await expect(page.getByText(/imported items? waiting for you/)).toBeVisible();
  // No analytics tiles, no greeting.
  await expect(page.getByText(/Good (morning|afternoon|evening)|Working late/)).toHaveCount(0);
});

test("inspector shows merged sources with evidence and history; completing offers undo", async ({ page }) => {
  await startDemo(page);
  await page.goto("/tasks?status=all");
  await page.getByText("Homework 3", { exact: true }).first().click();
  const panel = isMobile(page) ? page.getByRole("dialog", { name: /Task: Homework 3/ }) : page.getByRole("complementary", { name: /Task: Homework 3/ });
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name: /Sources/ }).click();
  await expect(panel.getByText("sets the deadline")).toBeVisible();
  await expect(panel.getByText("Gradescope page", { exact: true })).toBeVisible();
  await panel.getByRole("tab", { name: /History/ }).click();
  await expect(panel.getByText(/extended/i).first()).toBeVisible();
  await panel.getByRole("button", { name: "Mark “Homework 3” done" }).click();
  await expect(page.getByRole("status").filter({ hasText: "done" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Mark “Homework 3” not done" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(panel.getByRole("button", { name: "Mark “Homework 3” done" })).toBeVisible();
});

test("keyboard: j moves, x completes, undo restores; ⌘K navigates", async ({ page }) => {
  test.skip(isMobile(page), "keyboard flow is desktop-only");
  await startDemo(page);
  await page.goto("/upcoming");
  await expect(page.getByRole("heading", { name: "Upcoming" })).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("j");
  const first = page.locator("li[data-task-id]").first();
  const title = (await first.locator("p").first().textContent())!.trim();
  await page.keyboard.press("x");
  await expect(page.getByRole("status").filter({ hasText: `“${title}” done` })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("textbox", { name: "Search" }).fill("calendar");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/calendar/);
});

test("quick add understands course, day and time before saving", async ({ page }) => {
  await startDemo(page);
  await page.goto("/upcoming");
  const input = page.getByRole("textbox", { name: "Add a task" }).first();
  await input.fill("Essay draft demo101 tomorrow 5pm");
  await expect(page.getByText("DEMO 101", { exact: true }).last()).toBeVisible();
  await expect(page.getByText(/, 5:00 PM/).last()).toBeVisible();
  await input.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Added “Essay draft”" })).toBeVisible();
  await expect(page.getByText("Essay draft", { exact: true }).first()).toBeVisible();
});

test("selecting several tasks shows a bulk bar; bulk complete can be undone", async ({ page }) => {
  test.skip(isMobile(page), "multi-select uses modifier clicks");
  await startDemo(page);
  await page.goto("/tasks");
  const rows = page.locator("li[data-task-id]");
  await rows.nth(0).click({ modifiers: ["ControlOrMeta"] });
  await rows.nth(1).click({ modifiers: ["ControlOrMeta"] });
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: /Mark done/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "2 tasks done" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows.nth(0).getByRole("button", { name: /^Mark “.+” done$/ })).toHaveAttribute("aria-pressed", "false");
  await expect(rows.nth(1).getByRole("button", { name: /^Mark “.+” done$/ })).toHaveAttribute("aria-pressed", "false");
});

test("import review: a syllabus is added only after confirmation; vague dates are not invented", async ({ page }) => {
  await startDemo(page);
  await page.goto("/review");
  await page.getByRole("link", { name: /SAMPLE-demo101-syllabus\.pdf/ }).click();
  await expect(page.getByText("Project Proposal", { exact: true })).toBeVisible();
  await expect(page.getByText(/Week 5/).first()).toBeVisible();
  await page.getByRole("button", { name: /Add \d+ to my tasks/ }).click();
  await expect(page).toHaveURL(/\/upcoming/);
  await page.goto("/tasks?status=needs_date");
  await expect(page.locator("li[data-task-id]").first()).toBeVisible();
});

test("a pasted extension email updates the existing task", async ({ page }) => {
  await startDemo(page);
  await page.goto("/review?import=email");
  await page.getByRole("radio", { name: "Paste text" }).click();
  await page.getByRole("combobox", { name: "What are you pasting?" }).selectOption("email");
  const newDue = new Date(Date.now() + 4 * 86400000).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  await page.getByRole("textbox", { name: "Text to import" }).fill(`From: TA <ta@example.edu>\nDate: ${new Date().toUTCString()}\nSubject: [DEMO 202] Problem Set 5 extended\n\nProblem Set 5 has been extended by two days to ${newDue} at 5:00 PM.`);
  await page.getByRole("button", { name: "Find deadlines" }).click();
  await expect(page).toHaveURL(/\/review\//);
  await expect(page.getByText("Updates a task you have")).toBeVisible();
  await page.getByRole("button", { name: /Add 1 to my tasks/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /updated 1/ })).toBeVisible();
});

test("Sources never fake a connection; Gradescope is honestly import-only", async ({ page }) => {
  await startDemo(page);
  await page.goto("/sources");
  await expect(page.getByRole("heading", { name: "Gradescope" })).toBeVisible();
  await expect(page.getByText("Import only").first()).toBeVisible();
  await expect(page.getByText(/Gradescope has no API for students/)).toBeVisible();
  await expect(page.getByText("Working", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeDisabled(); // demo can't connect real accounts
});

test("calendar never scrolls sideways; selecting a day lists its deadlines", async ({ page }) => {
  await startDemo(page);
  await page.goto("/calendar");
  await expect(page.getByRole("radio", { name: "Month" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: /: [1-9] items?$/ }).first().click();
  await expect(page.locator("li[data-task-id]").first()).toBeVisible();
});

test("appearance can be switched to dark and stays dark after reload", async ({ page }) => {
  await startDemo(page);
  await page.goto("/settings#appearance");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("radio", { name: "Match system" }).click();
});

test("a new account goes through onboarding, which can be skipped", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Email").fill(`e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.edu`);
  await page.getByLabel("Password").fill("e2e-password-123456");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/welcome/);
  await expect(page.getByRole("heading", { name: "Where do you study?" })).toBeVisible();
  // Nothing about the student's school is assumed.
  await expect(page.getByLabel("School")).toHaveValue("");
  await expect(page.getByLabel("Current term")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Does your school use Canvas?" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/UC San Diego|UCSD|canvas\.ucsd\.edu/);
  await page.getByRole("button", { name: "Skip setup" }).click();
  await expect(page).toHaveURL(/\/today/);
  await expect(page.getByText("Nothing due in the next seven days.")).toBeVisible();
});

test("signed-out users are sent to sign in; old URLs redirect", async ({ page }) => {
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();
});
