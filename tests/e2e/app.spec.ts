import { readdirSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

/** Every test gets its own isolated demo sandbox (fictional DEMO courses parsed by the real engine). */
async function startDemo(page: Page) {
  await page.goto("/");
  expect((await page.request.post("/api/demo", { headers: { Origin: new URL(page.url()).origin } })).ok()).toBe(true);
  await page.goto("/today");
  await expect(page).toHaveURL(/\/today/);
  await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1200) < 768;

/** Where the server has AI configured, a new account is asked about it first, and once. */
async function answerAiQuestion(page: Page) {
  const ai = page.getByRole("heading", { name: "Use AI to find deadlines?" });
  await expect(ai.or(page.getByRole("heading", { name: "School and term" }))).toBeVisible();
  // A click before the page is interactive is lost, so retry until the answer is saved.
  await expect(async () => {
    if (await ai.isVisible()) await page.getByRole("button", { name: "Continue without AI" }).click();
    await expect(ai).toHaveCount(0, { timeout: 1500 });
  }).toPass();
}

test("Today answers what's overdue, due today and coming up — with exams and changes in the margin", async ({ page }) => {
  await startDemo(page);
  const session = page.locator("summary").filter({ hasText: "Demo session" });
  await expect(session).toBeVisible();
  await session.click();
  await expect(page.getByText(/Fictional courses\. Deleted /)).toBeVisible();
  await session.click();
  await expect(page.getByRole("region", { name: "Overdue" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Exams ahead" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent changes" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Review [0-9]+ imported items?/ })).toBeVisible();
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

test("inspecting a deadline makes no edit, and a failed date change can be retried", async ({ page }) => {
  await startDemo(page);
  const created = await page.request.post("/api/tasks", {
    headers: { Origin: new URL(page.url()).origin },
    data: { title: "Lab report", type: "assignment", dueAt: "2026-12-10T18:00:00.000Z", allDay: false },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  let writes = 0;
  await page.route(`**/api/tasks/${id}`, async (route) => {
    if (route.request().method() === "PATCH" && ++writes === 1) {
      await route.fulfill({ status: 503, json: { error: "Save unavailable" } });
    } else await route.continue();
  });
  await page.goto(`/tasks?task=${id}`);
  const due = page.getByLabel("Due date", { exact: true });
  const time = page.getByLabel("Due time", { exact: true });
  const late = page.getByLabel("Late deadline time", { exact: true });
  await expect(time).toBeVisible();
  const original = await due.inputValue();
  await time.focus();
  await late.focus();
  await late.blur();
  await due.fill("2026-12-14");
  await expect(due).toHaveValue(original);
  expect(writes).toBe(1);
  const saved = page.waitForResponse((res) => res.url().endsWith(`/api/tasks/${id}`) && res.request().method() === "PATCH" && res.ok());
  await due.fill("2026-12-14");
  await saved;
  await page.reload();
  await expect(due).toHaveValue("2026-12-14");
  expect(writes).toBe(2);
});

test("keyboard: j moves, x completes, undo restores; ⌘K navigates", async ({ page }) => {
  test.skip(isMobile(page), "keyboard flow is desktop-only");
  await startDemo(page);
  await page.goto("/upcoming");
  await expect(page.getByRole("heading", { name: "Upcoming" })).toBeVisible();
  // The heading renders before the tasks load; pressing j before then selects nothing.
  const first = page.locator("li[data-task-id]").first();
  await expect(first).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("j");
  const title = (await first.locator("p").first().textContent())!.trim();
  await page.keyboard.press("x");
  await expect(page.getByRole("status").filter({ hasText: `“${title}” done` })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  // Let the unfiltered results arrive before hitting Enter during the search debounce.
  await expect(palette.locator('[id^="cmd-t-"]').first()).toBeVisible();
  await palette.getByRole("textbox", { name: "Search" }).fill("calendar");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/calendar/);
});

test("quick add understands course, day and time before saving", async ({ page }) => {
  await startDemo(page);
  await page.goto("/upcoming");
  const input = page.getByRole("textbox", { name: "Add a task" }).first();
  await input.fill("Essay draft demo101 tomorrow 5pm");
  await expect(page.getByText("DATA 101", { exact: true }).last()).toBeVisible();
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

test("a syllabus is added at once; only a date it leaves open waits in Review, and none is invented", async ({ page }) => {
  await startDemo(page);
  // A week stays a week: added, with no made-up day.
  await page.goto("/tasks?status=all");
  const proposal = page.locator("li[data-task-id]").filter({ hasText: "Project Proposal" });
  await expect(proposal).toContainText("Day not announced");
  await page.getByLabel("Group by").selectOption("none");
  await expect(proposal).toContainText("Week 5");
  await page.goto("/review");
  await page.getByRole("link", { name: /SAMPLE-data101-syllabus\.pdf/ }).click();
  await expect(page.getByText("Exam 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Project Proposal", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Add \d+ to my tasks/ }).click();
  await expect(page).toHaveURL(/\/upcoming/);
  await page.goto("/tasks?status=needs_date");
  await expect(page.locator("li[data-task-id]").filter({ hasText: "Exam 2" })).toBeVisible();
});

test("a pasted extension email updates the existing task", async ({ page }) => {
  await startDemo(page);
  await page.goto("/review?import=email");
  await page.getByRole("radio", { name: "Paste text" }).click();
  await page.getByRole("combobox", { name: "What are you pasting?" }).selectOption("email");
  const newDue = new Date(Date.now() + 4 * 86400000).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  await page.getByRole("textbox", { name: "Text to import" }).fill(`From: TA <ta@example.edu>\nDate: ${new Date().toUTCString()}\nSubject: [DEMO 202] Problem Set 5 extended\n\nProblem Set 5 has been extended by two days to ${newDue} at 5:00 PM.`);
  await page.getByRole("button", { name: "Find deadlines" }).click();
  // A clear update to a task the student has is applied at once, as a sync applies it.
  await expect(page.getByRole("status").filter({ hasText: /^1 updated$/ })).toBeVisible();
  await expect(page).not.toHaveURL(/\/review\/[0-9a-f-]+/);
  await page.goto("/tasks");
  const row = page.locator("li[data-task-id]").filter({ hasText: "Problem Set 5" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(new Date(Date.now() + 4 * 86400000).toLocaleDateString("en-US", { month: "short", day: "numeric" }));
  await expect(row).toContainText("5:00 PM");
});

test("Sources never fake a connection; Gradescope is honestly import-only", async ({ page }) => {
  await startDemo(page);
  await page.goto("/sources");
  await expect(page.getByRole("heading", { name: "Gradescope" })).toBeVisible();
  await expect(page.getByText("Import only").first()).toBeVisible();
  await expect(page.getByText(/“Webpage, HTML only”/)).toBeVisible();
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

test("daylight is the default and both explicit dark and system preferences persist", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await startDemo(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.goto("/settings#appearance");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("radio", { name: "Match system" }).click();
  await page.reload();
  await expect(page.getByRole("radio", { name: "Match system" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

/** A real round trip through the local SMTP sink. No application-side verification bypass. */
async function signupWithCode(page: Page) {
  await page.goto("/signup");
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.edu`;
  await page.getByLabel("School email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-123456");
  await page.getByRole("button", { name: "Create account" }).click();
  const field = page.getByLabel("Verification code");
  await expect(field).toBeVisible();
  await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  const inbox = process.env.E2E_MAIL_DIR || ".data/mail";
  const mail = readdirSync(inbox).filter(f => f.endsWith(".eml")).reverse()
    .map(f => readFileSync(inbox + "/" + f, "utf8")).find(text => text.includes("To: " + email));
  const code = mail?.match(/code is (\d{6})/i)?.[1];
  if (!code) throw new Error("No signup code in the local SMTP sink. Check npm run mail-sink.");
  await field.fill(code === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Verify and create account" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("incorrect");
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  await field.fill(code);
  await page.getByRole("button", { name: "Verify and create account" }).click();
  await expect(page).toHaveURL(/\/welcome/);
  expect(await (await page.request.get("/api/auth/me")).json()).toMatchObject({ email, emailVerified: true });
  return email;
}

test("school signup rejects a personal address before sending a code", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("School email").fill("new@example.test");
  await page.getByLabel("Password").fill("e2e-password-123456");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Use your school email");
  await expect(page.getByLabel("Verification code")).toHaveCount(0);
});

test("resend code is available after a minute away from the signup tab", async ({ page }) => {
  await page.clock.install();
  await page.route("**/api/auth/signup", route => route.fulfill({ json: { verificationRequired: true } }));
  await page.goto("/signup");
  await page.getByLabel("School email").fill("returning@example.edu");
  await page.getByLabel("Password").fill("e2e-password-123456");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
  // Simulate a suspended tab. Only one timer callback runs during this jump.
  await page.clock.fastForward(61_000);
  const resend = page.getByRole("button", { name: "Resend code" });
  await expect(resend).toBeEnabled();
  await resend.click();
  await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
});

test("the verified school account can sign out and back in", async ({ page }) => {
  const email = await signupWithCode(page);
  const headers = { Origin: new URL(page.url()).origin };
  expect((await page.request.post("/api/auth/logout", { headers })).ok()).toBe(true);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
  const login = await page.request.post("/api/auth/login", { headers, data: { email, password: "e2e-password-123456" } });
  expect(login.ok()).toBe(true);
  expect(await (await page.request.get("/api/account/sign-in-methods")).json()).toMatchObject({ email, schoolEmailVerified: true });
  expect(await (await page.request.get("/api/settings")).json()).toMatchObject({ reminderEmails: [email] });
  const wrongAddress = await page.request.patch("/api/settings", { headers, data: { notificationEmail: "unrelated@example.edu" } });
  expect(wrongAddress.status()).toBe(400);
  expect((await (await page.request.get("/api/settings")).json()).notificationEmail).toBeNull();
});

test("a new account goes through onboarding, which can be skipped", async ({ page }) => {
  await signupWithCode(page);
  await answerAiQuestion(page);
  await expect(page.getByRole("heading", { name: "School and term" })).toBeVisible();
  // Nothing about the student's school is assumed.
  await expect(page.getByLabel("School")).toHaveValue("");
  await expect(page.getByLabel("Current term")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Connect Canvas" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/UC San Diego|UCSD|canvas\.ucsd\.edu/);
  await expect(page.getByRole("button", { name: "Skip this step" })).toHaveCount(0);
  await page.getByRole("button", { name: "Continue without Canvas" }).click();
  await expect(page.getByRole("heading", { name: /^(Course materials|Course emails)$/ })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect Canvas" })).toBeVisible();
  await page.getByRole("button", { name: "Skip setup" }).click();
  await expect(page).toHaveURL(/\/today/);
  // A new account has no sources yet, so the empty Today says so instead of implying nothing is due.
  await expect(page.getByText("No deadlines yet", { exact: true })).toBeVisible();
});

test("onboarding finds a U.S. school and offers typical term dates to check before adding", async ({ page }) => {
  await signupWithCode(page);
  await answerAiQuestion(page);
  // Typing before the page is interactive is lost, so retry until the search answers.
  await expect(async () => {
    await page.getByLabel("School").fill("ohio state");
    await expect(page.getByRole("option", { name: /Ohio State University-Main Campus/ })).toBeVisible({ timeout: 2000 });
  }).toPass();
  await page.getByRole("option", { name: /Ohio State University-Main Campus/ }).click();
  await expect(page.getByText("Ohio State University-Main Campus", { exact: true })).toBeVisible();
  await expect(page.getByText(/Typical semester dates/)).toBeVisible();
  // Typical dates open in the form, prefilled, so they're checked before anything is saved.
  await page.locator("button[aria-pressed]").first().click();
  await expect(page.getByLabel("Term name")).toHaveValue(/^(Fall|Spring) \d{4}$/);
  await expect(page.getByLabel("Term starts")).not.toHaveValue("");
  await page.getByRole("button", { name: "Add term" }).click();
  await expect(page.getByLabel("Current term")).toBeVisible();
  // A school that isn't listed can still be typed in.
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("School").fill("Zzyzx Night College");
  await page.getByRole("option", { name: "Use “Zzyzx Night College”" }).click();
  await expect(page.getByText("Zzyzx Night College")).toBeVisible();
});

test("the landing preview is the real task row: checking a sample task works without an account", async ({ page }) => {
  await page.goto("/");
  const preview = page.getByRole("region", { name: "Interactive sample workspace" });
  await expect(preview.getByText("Deadline moved")).toBeVisible();
  await preview.getByRole("button", { name: "Mark “Homework 10” done" }).click();
  await expect(preview.getByRole("button", { name: "Mark “Homework 10” not done" })).toBeVisible();
  await expect(preview.getByRole("region", { name: "Done recently" })).toContainText("Homework 10");
});

test("landing and Today never scroll sideways on a 320px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect((await page.request.post("/api/demo", { headers: { Origin: new URL(page.url()).origin } })).ok()).toBe(true);
  await page.goto("/today");
  await expect(page.locator("li[data-task-id]").first()).toBeVisible();
  const title = "Comprehensive examination in statistical methods and the interpretation of environmental field observations";
  const origin = new URL(page.url()).origin;
  const added = await page.request.post("/api/tasks", {
    headers: { Origin: origin },
    data: { title, type: "exam", dueAt: new Date(Date.now() + 2 * 86400000).toISOString() },
  });
  expect(added.ok()).toBe(true);
  await page.reload();
  await expect(page.locator("li[data-task-id]").getByRole("button", { name: title, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("signed-out users are sent to sign in; old URLs redirect", async ({ page }) => {
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();
});

test("shared sources lead from the tree to spreadsheet and announcement review", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Shared updates" }).click();
  await expect(page.getByRole("img", { name: /Class post, Spreadsheet, Email/ })).toBeVisible();
  await startDemo(page);
  await page.goto("/sources");
  await page.getByRole("link", { name: "Paste cells" }).click();
  await page.getByRole("button", { name: "Try sample cells" }).click();
  await expect(page.getByRole("textbox", { name: "Text to import" })).toHaveValue(/Project proposal/);
  await page.getByRole("textbox", { name: "Text to import" }).fill("Title\tDue date\tCourse\nLab 47\t2027-03-12\tBIO 101");
  await page.getByRole("button", { name: "Find deadlines" }).click();
  // A row with a stated date is added at once; only exceptions wait in Review.
  await expect(page.getByRole("status").filter({ hasText: /^Added 1 task$/ })).toBeVisible();
  await page.goto("/sources");
  await page.getByRole("link", { name: "Paste an announcement" }).click();
  await page.getByLabel("Posted in").selectOption("Piazza");
  await page.getByLabel("Course code").fill("BIO 101");
  await page.getByRole("textbox", { name: "Text to import" }).fill("Lab 47 is extended to tomorrow at 5 pm.");
  const find = page.getByRole("button", { name: "Find deadlines" });
  await expect(find).toBeDisabled();
  await page.getByLabel("Posted on").fill("2027-03-14");
  await find.click();
  await expect(page.getByRole("heading", { name: "Piazza announcement" })).toBeVisible();
  await expect(page.getByText("Updates a task you have")).toBeVisible();
});
