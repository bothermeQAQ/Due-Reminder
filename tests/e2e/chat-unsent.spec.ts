import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { and, eq, inArray } from "drizzle-orm";
import { upcomingTermYear } from "../../src/lib/chat-policy";
import { createPgDb, schema as s } from "../../src/server/db/client";
import { randomToken, sha256 } from "../../src/server/security/crypto";
import { localTargets } from "../helpers/e2e";

const dbURL = process.env.E2E_CHAT_DB_URL;
test.skip(!dbURL, "Set E2E_CHAT_DB_URL and E2E_BASE_URL for the local class chat test.");

/** Two members and an administrator of one made-up chat, removed again afterwards. */
async function withChat(run: (x: { origin: string; db: ReturnType<typeof createPgDb>["db"]; roomId: string; ana: Person; ben: Person; staff: Person; domain: string }) => Promise<void>) {
  const { origin, connection } = localTargets(process.env.E2E_BASE_URL, dbURL!);
  const { db, pool } = createPgDb(connection);
  const institutionId = randomUUID(), roomId = randomUUID();
  const domain = `school-${institutionId.slice(0, 8)}.example.edu`;
  const make = (name: string) => ({ id: randomUUID(), name, email: `${name.toLowerCase()}@${domain}`, token: randomToken() });
  const [ana, ben, staff] = [make("Ana"), make("Ben"), make("Staff")];
  const people = [ana, ben, staff];
  const now = new Date(), until = new Date(now.getTime() + 60 * 86_400_000);
  try {
    await db.insert(s.users).values(people.map(({ id, email, name }) => ({ id, email, name, emailVerifiedAt: now })));
    await db.insert(s.userSettings).values(people.map(({ id }) => ({ userId: id, onboardedAt: now, aiDecisionAt: now, tourWebSeenAt: now })));
    await db.insert(s.sessions).values(people.map(({ id, token }) => ({ id: sha256(token), userId: id, expiresAt: until })));
    await db.insert(s.staffRoles).values({ userId: staff.id, role: "platform_admin", grantedBy: "cli" });
    await db.insert(s.chatInstitutions).values({ id: institutionId, name: `Unsent University ${domain}`, emailDomains: [domain] });
    await db.insert(s.chatRooms).values({ id: roomId, institutionId, courseCode: "DATA 101", offeringKey: roomId, termSeason: "fall", termYear: 2030, termLabel: "Fall 2030", endsOn: until.toISOString().slice(0, 10) });
    await db.insert(s.chatMemberships).values([ana, ben].map((p) => ({ roomId, userId: p.id, displayName: p.name, verifiedVia: "manual", verifiedEmail: p.email, verifiedAt: now, verifiedUntil: until })));
    await run({ origin, db, roomId, ana, ben, staff, domain });
  } finally {
    await db.delete(s.chatRooms).where(eq(s.chatRooms.institutionId, institutionId));
    await db.delete(s.chatInstitutions).where(eq(s.chatInstitutions.id, institutionId));
    await db.delete(s.users).where(inArray(s.users.id, people.map((p) => p.id)));
    await pool.end();
  }
}
type Person = { id: string; name: string; email: string; token: string };
const signIn = (page: Page, origin: string, p: Person) => page.context().addCookies([{ name: "dr_session", value: p.token, url: origin, httpOnly: true, sameSite: "Lax" }]);
const type = async (page: Page, body: string) => {
  await page.getByRole("textbox", { name: "Message DATA 101", exact: true }).fill(body);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const log = (page: Page) => page.getByRole("log", { name: "Messages" });
const stored = (page: Page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("dr-unsent:")).length);

test("a message that failed survives a refresh, waits for Retry and is posted once", async ({ page }) => {
  await withChat(async ({ origin, db, roomId, ana }) => {
    await signIn(page, origin, ana);
    await page.goto(`/chats/${roomId}`);
    await expect(log(page)).toBeVisible();
    // The server saves the first message but the answer is lost; the second never leaves.
    const post = `**/api/chats/${roomId}/messages`;
    let n = 0;
    await page.route(post, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      if (n++ === 0) await route.fetch();
      await route.abort();
    });
    await type(page, "Answer got lost");
    await type(page, "Never left");
    await expect(log(page).getByText("Not sent").or(log(page).getByText(/Couldn’t connect/)).first()).toBeVisible();
    await page.reload();
    await expect(log(page).getByText("Never left", { exact: true })).toHaveCount(1);
    // The one that did arrive is an ordinary message now.
    await expect(log(page).getByText("Answer got lost", { exact: true })).toHaveCount(1);
    await expect(log(page).getByRole("button", { name: "Retry" })).toHaveCount(1);
    await page.waitForTimeout(4_000);
    const saved = () => db.select().from(s.chatMessages).where(and(eq(s.chatMessages.roomId, roomId), eq(s.chatMessages.authorId, ana.id)));
    expect((await saved()).map((m) => m.body)).toEqual(["Answer got lost"]);
    await page.unroute(post);
    await log(page).getByRole("button", { name: "Retry" }).click();
    await expect(log(page).getByRole("button", { name: "Retry" })).toHaveCount(0);
    await expect.poll(async () => (await saved()).map((m) => m.body)).toEqual(["Answer got lost", "Never left"]);
    expect(await stored(page)).toBe(0);
    await page.reload();
    await expect(log(page).getByText("Never left", { exact: true })).toHaveCount(1);
  });
});

test("unsent messages stay with their account and go on leaving or losing access", async ({ page }) => {
  await withChat(async ({ origin, db, roomId, ana, ben }) => {
    const post = `**/api/chats/${roomId}/messages`;
    await page.route(post, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
    await signIn(page, origin, ana);
    await page.goto(`/chats/${roomId}`);
    await type(page, "Only for Ana");
    await expect(log(page).getByRole("button", { name: "Retry" })).toBeVisible();
    expect(await stored(page)).toBe(1);
    // The same tab, another account.
    await signIn(page, origin, ben);
    await page.goto(`/chats/${roomId}`);
    await expect(log(page)).toBeVisible();
    await expect(page.getByText("Only for Ana")).toHaveCount(0);
    expect(await stored(page)).toBe(0);

    await type(page, "Before leaving");
    await expect(log(page).getByRole("button", { name: "Retry" })).toBeVisible();
    await db.update(s.chatMemberships).set({ status: "removed" }).where(and(eq(s.chatMemberships.roomId, roomId), eq(s.chatMemberships.userId, ben.id)));
    await expect(page.getByText("Removed from this chat", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Before leaving")).toHaveCount(0);
    expect(await stored(page)).toBe(0);
  });
});

test("no chat, no school and a ban each lead to a way to ask", async ({ page }) => {
  await withChat(async ({ origin, db, roomId, ana }) => {
    await signIn(page, origin, ana);
    await page.goto("/chats");
    await page.getByRole("button", { name: "Find a chat" }).first().click();
    const find = page.getByRole("dialog", { name: "Find a class chat" });
    await find.getByRole("searchbox").fill("ZZZ 999");
    await expect(find.getByRole("link", { name: "Request a chat" })).toHaveAttribute("href", "/support#class-chats");
    await db.update(s.chatMemberships).set({ status: "banned" }).where(and(eq(s.chatMemberships.roomId, roomId), eq(s.chatMemberships.userId, ana.id)));
    await page.goto(`/chats/${roomId}`);
    await page.getByRole("link", { name: "Appeal" }).click();
    await expect(page).toHaveURL(/\/support#class-chats$/);
    await expect(page.getByRole("link", { name: "email your appeal" })).toHaveAttribute("href", /^mailto:/);
    await db.update(s.users).set({ email: `ana-${ana.id}@elsewhere.example.org` }).where(eq(s.users.id, ana.id));
    await page.goto("/chats");
    await expect(page.getByRole("link", { name: "Request a chat" })).toBeVisible();
  });
});

test("a new chat starts without a term, fills in its year and refuses another term's dates", async ({ page }) => {
  await withChat(async ({ origin, staff }) => {
    await signIn(page, origin, staff);
    await page.goto("/admin/chats");
    await page.getByRole("button", { name: "New chat" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New class chat" });
    const term = dialog.getByRole("combobox", { name: "Term" });
    await expect(term).toHaveValue("");
    await term.selectOption("winter");
    const year = upcomingTermYear("winter", new Date().toLocaleDateString("en-CA"));
    await expect(dialog.getByLabel("Year")).toHaveValue(String(year));
    await dialog.getByLabel("Last day of term").fill(`${year}-06-12`);
    await expect(dialog.getByText(`These dates don’t fit Winter ${year}.`)).toBeVisible();
    await dialog.getByLabel("Last day of term").fill(`${year}-03-20`);
    await expect(dialog.getByText(/These dates don’t fit/)).toHaveCount(0);
  });
});
