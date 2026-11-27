import { expect, test, type Page } from "@playwright/test";

async function startDemo(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good|Working late/);
}

test("demo dashboard shows real-parsed sample data and honest source statuses", async ({ page }) => {
  await startDemo(page);
  await expect(page.getByText("Demo", { exact: true })).toBeVisible();
  await expect(page.getByText("Recent changes")).toBeVisible();
  await expect(page.getByText("Configuration required").first()).toBeVisible(); // Gmail without OAuth creds
  await expect(page.getByRole("link", { name: /To review/ })).toContainText(/[1-9]/); // sample syllabus waiting
  await expect(page.getByText("Next up")).toBeVisible();
});

test("task detail shows merged sources, evidence and change history; mark done works", async ({ page }) => {
  await startDemo(page);
  await page.goto("/tasks?status=all");
  await page.getByRole("link", { name: "Homework 3", exact: true }).first().click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("tab", { name: /Sources/ }).click();
  await expect(drawer.getByText("Sets the deadline")).toBeVisible();
  await expect(drawer.getByText("Gradescope page", { exact: true })).toBeVisible();
  await drawer.getByRole("tab", { name: /History/ }).click();
  await expect(drawer.getByText(/extended/).first()).toBeVisible();
  await drawer.getByRole("button", { name: "Mark done" }).click();
  await expect(drawer.getByRole("button", { name: "Mark not done" })).toBeVisible();
});

test("import review: commit the sample syllabus and see tasks on the calendar list", async ({ page }) => {
  await startDemo(page);
  await page.goto("/review");
  await page.getByRole("link", { name: /Syllabus: SAMPLE-demo101-syllabus\.pdf/ }).click();
  await expect(page.getByText("Project Proposal", { exact: true })).toBeVisible();
  await expect(page.getByText("Week only").first()).toBeVisible();
  await page.getByRole("button", { name: /Import \d+ selected/ }).click();
  await expect(page).toHaveURL(/\/tasks/);
  await page.goto("/calendar");
  await page.getByRole("tab", { name: "List" }).click();
  await expect(page.getByText("Midterm Exam").first()).toBeVisible();
  await expect(page.getByText(/Not on the calendar yet/)).toBeVisible(); // Week-5 / TBD items are not invented dates
});

test("paste an extension email and see it update the existing task", async ({ page }) => {
  await startDemo(page);
  await page.goto("/review");
  await page.getByRole("tab", { name: "Paste text" }).click();
  await page.getByRole("textbox").first().fill("From: TA <ta@example.edu>\nDate: " + new Date().toUTCString() + "\nSubject: [DEMO 202] Problem Set 5 extended\n\nProblem Set 5 has been extended by two days to " + new Date(Date.now() + 4 * 86400000).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) + " at 5:00 PM.");
  await page.getByRole("button", { name: "Extract deadlines" }).click();
  await expect(page).toHaveURL(/\/review\//);
  await expect(page.getByText("Updates existing", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Import 1 selected/ }).click();
  await expect(page.getByText(/1 updated/)).toBeVisible();
});

test("integrations page never fakes connections in demo mode", async ({ page }) => {
  await startDemo(page);
  await page.goto("/integrations");
  await expect(page.getByText("Direct API unsupported").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Gmail (read-only)" })).toBeDisabled();
});

test("signed-out users are redirected to sign in", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
});
