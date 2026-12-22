import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { devices, expect, test, type Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { createPgDb, schema as s } from "../../src/server/db/client";
import { randomToken, sha256 } from "../../src/server/security/crypto";
import { localTargets } from "../helpers/e2e";

const course = "DSC 190";
const notice = "Bring your notebook to the lab.";
const firstMessage = "Our study group meets in the library.";
const responseMessage = "I can join after the lab.";
const composer = (page: Page) => page.getByRole("textbox", { name: `Message ${course}`, exact: true });
const messages = (page: Page) => page.getByRole("log", { name: "Messages" });

async function send(page: Page, body: string) {
  await composer(page).fill(body);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // Pending and failed optimistic rows do not have message actions.
  await expect(messages(page).getByRole("listitem").filter({ hasText: body }).getByRole("button", { name: "Actions for your message" })).toBeAttached();
}

async function expectLocked(page: Page, roomId: string) {
  await expect(messages(page)).toHaveCount(0);
  await expect(composer(page)).toHaveCount(0);
  for (const text of [firstMessage, responseMessage, notice]) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  const history = await page.request.get(`/api/chats/${roomId}/messages`, { maxRedirects: 0 });
  expect(history.status()).toBe(403);
  expect(history.headers()["cache-control"]).toContain("no-store");
  const metadata = await page.request.get(`/api/chats/${roomId}`, { maxRedirects: 0 });
  expect(metadata.status()).toBe(200);
  expect(await metadata.json()).toMatchObject({ access: { canRead: false, canPost: false }, pinnedNotice: null });
}

test("class chat requires approval and clears the open conversation when staff remove a student", async ({ page, browser, baseURL }, testInfo) => {
  const dbURL = process.env.E2E_CHAT_DB_URL;
  test.skip(!dbURL, "Set E2E_CHAT_DB_URL and E2E_BASE_URL for the local class chat test.");
  test.setTimeout(90_000);
  const { origin, connection } = localTargets(process.env.E2E_BASE_URL, dbURL!);
  expect(new URL(baseURL!).origin).toBe(origin);

  const roomId = randomUUID();
  const institutionId = randomUUID();
  const tag = institutionId.slice(0, 8);
  const domain = `school-${tag}.example.edu`;
  const student = { id: randomUUID(), email: `student@${domain}`, name: "Sam", token: randomToken() };
  const staff = { id: randomUUID(), email: `staff@${domain}`, name: "Alex", token: randomToken() };
  const people = [student, staff];
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 86_400_000);
  const year = now.getUTCFullYear();
  const chat = `/chats/${roomId}`;
  const displayName = "Sam Lee";
  const shot = async (p: Page, step: string) => {
    const dir = process.env.E2E_CHAT_SHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await p.screenshot({ path: join(dir, `chat-${testInfo.project.name}-${step}.png`), animations: "disabled", fullPage: true });
  };

  const staffContext = await browser.newContext({ ...devices[testInfo.project.name === "mobile" ? "Pixel 7" : "Desktop Chrome"], baseURL: origin });
  const { db, pool } = createPgDb(connection);
  let seeded = false;
  try {
    await db.transaction(async (tx) => {
      await tx.insert(s.users).values(people.map(({ id, email, name }) => ({ id, email, name, emailVerifiedAt: now })));
      await tx.insert(s.userSettings).values(people.map(({ id }) => ({ userId: id, onboardedAt: now, aiDecisionAt: now, tourWebSeenAt: now })));
      await tx.insert(s.sessions).values(people.map(({ id, token }) => ({ id: sha256(token), userId: id, expiresAt: expires })));
      await tx.insert(s.staffRoles).values({ userId: staff.id, role: "platform_admin", grantedBy: "cli" });
      await tx.insert(s.chatInstitutions).values({ id: institutionId, name: `Example University ${tag}`, emailDomains: [domain] });
      await tx.insert(s.chatRooms).values({
        id: roomId, institutionId, courseCode: course, courseTitle: "Data Science Tools", offeringKey: `${institutionId}|${year}-fall|${course}`,
        termSeason: "fall", termYear: year, termLabel: `Fall ${year}`, endsOn: expires.toISOString().slice(0, 10), pinnedNotice: notice, pinnedAt: now,
      });
      await tx.insert(s.chatMemberships).values({
        roomId, userId: staff.id, displayName: staff.name, role: "moderator", verifiedVia: "manual", verifiedEmail: staff.email, verifiedAt: now, verifiedUntil: expires,
      });
    });
    seeded = true;
    const reviewer = await staffContext.newPage();
    for (const [p, person] of [[page, student], [reviewer, staff]] as const) {
      await p.context().route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await p.context().addCookies([{ name: "dr_session", value: person.token, url: origin, httpOnly: true, sameSite: "Lax" }]);
      const me = await p.request.get("/api/auth/me", { maxRedirects: 0 });
      expect(me.status(), "The running app must point at E2E_CHAT_DB_URL").toBe(200);
      expect(await me.json()).toMatchObject({ id: person.id, chatStaff: person === staff ? "admin" : null });
    }

    expect((await page.request.post(`/api/chats/${roomId}/messages/invalid/report`)).status()).toBe(404);
    expect((await reviewer.request.get("/api/admin/chats/requests?roomId=invalid")).status()).toBe(404);
    await reviewer.goto(chat);
    await send(reviewer, firstMessage);
    await page.goto(chat);
    const request = page.getByRole("button", { name: "Request to join", exact: true });
    await expect(request).toBeVisible();
    await expectLocked(page, roomId);
    await shot(page, "01-locked");
    await request.click();
    const joinDialog = page.getByRole("dialog", { name: `Join ${course}` });
    await joinDialog.getByLabel("Display name").fill(displayName);
    await joinDialog.getByRole("checkbox", { name: "I agree to the rules" }).check();
    await joinDialog.getByRole("button", { name: "Request to join" }).click();
    await expect(page.getByText("Waiting for approval", { exact: true })).toBeVisible();
    await expectLocked(page, roomId);
    await shot(page, "02-waiting");

    await reviewer.goto(`/admin/requests?room=${roomId}`);
    const application = reviewer.getByRole("listitem").filter({ hasText: student.email });
    await expect(application.getByText(displayName, { exact: true })).toBeVisible();
    await shot(reviewer, "03-review");
    await application.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(reviewer.getByText("No requests waiting", { exact: true })).toBeVisible();
    await page.bringToFront();
    // The waiting screen polls every 20 seconds. Keep the same student document throughout.
    await expect(messages(page).getByText(firstMessage, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await send(page, responseMessage);
    await shot(page, "04-chat");
    await reviewer.goto(chat);
    await expect(messages(reviewer).getByText(responseMessage, { exact: true })).toBeVisible();

    // An open report dialog quotes the original text outside the message list.
    await page.bringToFront();
    await messages(page).getByRole("button", { name: /^Actions for Alex/ }).click();
    await page.getByRole("menuitem", { name: /^Report/ }).click();
    const report = page.getByRole("dialog", { name: "Report message" });
    await expect(report.getByText(firstMessage, { exact: true })).toBeVisible();
    await reviewer.goto(`/admin/chats/${roomId}`);
    await reviewer.getByRole("button", { name: `Actions for ${displayName}` }).click();
    await reviewer.getByRole("menuitem", { name: /^Remove/ }).click();
    await reviewer.getByRole("dialog", { name: `Remove ${displayName}?` }).getByRole("button", { name: "Remove", exact: true }).click();
    await expect(reviewer.getByRole("button", { name: "Show 1 former member" })).toBeVisible();
    await page.bringToFront();
    await expect(page.getByText("Removed from this chat", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(report).toHaveCount(0);
    await expectLocked(page, roomId);
    await shot(page, "05-removed");
  } finally {
    try {
      await Promise.allSettled([staffContext.close(), page.close()]);
      if (seeded) await db.transaction(async (tx) => {
        // These rows survive the room/user cascades. Other workers use different UUIDs.
        const keys = people.flatMap(({ id }) => [`chat-send:${id}:${roomId}`, `chat-send-hour:${id}`]);
        await tx.delete(s.rateLimits).where(inArray(s.rateLimits.key, [...keys, `chat-request:${student.id}`]));
        await tx.delete(s.chatModerationActions).where(eq(s.chatModerationActions.roomId, roomId));
        await tx.delete(s.chatRooms).where(eq(s.chatRooms.id, roomId));
        await tx.delete(s.chatInstitutions).where(eq(s.chatInstitutions.id, institutionId));
        await tx.delete(s.users).where(inArray(s.users.id, people.map((p) => p.id)));
      });
    } finally {
      await pool.end();
    }
  }
});
