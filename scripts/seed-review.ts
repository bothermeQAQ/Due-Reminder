/**
 * Made-up accounts, calendar and class chats for checking the app by hand: scripts/local-review.sh.
 * Refuses any database that isn't a disposable one on this computer.
 */
import { and, eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { upcomingTermYear } from "../src/lib/chat-policy";
import { parseIcs } from "../src/server/adapters/canvas-ics";
import { hashPassword } from "../src/server/auth/password";
import { createBan } from "../src/server/community/admin";
import { CHAT_RULES_VERSION } from "../src/server/community/constants";
import { sendMessage } from "../src/server/community/messages";
import { offeringKey } from "../src/server/community/names";
import { decideRequest, moderateMember } from "../src/server/community/review";
import { requestAccess } from "../src/server/community/rooms";
import { createPgDb, schema as s } from "../src/server/db/client";
import { ingestCandidates } from "../src/server/engine/ingest";
import { createManualTask, taskInputSchema } from "../src/server/services/tasks";

const PASSWORD = "local-review-only";
const TZ = "America/Los_Angeles";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "postgres://unset/unset");
  if (url.hostname !== "127.0.0.1" || url.search || !/(^|_)(test|e2e|qa)(_|$)/.test(url.pathname.slice(1))) throw new Error("Seeds only a disposable database on 127.0.0.1.");
  const { db, pool } = createPgDb(url.href);
  try {
    const passwordHash = await hashPassword(PASSWORD);
    // Out of setup with one task, and hasn't seen the first-run tour.
    if (!(await db.select().from(s.users).where(eq(s.users.email, "new@review.example.edu"))).length) {
      const [u] = await db.insert(s.users).values({ email: "new@review.example.edu", name: "Jo Park", passwordHash, timezone: TZ, emailVerifiedAt: new Date() }).returning();
      await db.insert(s.userSettings).values({ userId: u.id, onboardedAt: new Date(), aiDecisionAt: new Date() });
      await createManualTask(db, u.id, taskInputSchema.parse({ title: "Reading response", dueAt: DateTime.now().plus({ days: 2 }).toUTC().toISO() }), TZ, false);
    }
    if ((await db.select().from(s.users).where(eq(s.users.email, "student@review.example.edu"))).length) return console.log("Already seeded.");
    const now = DateTime.now().setZone(TZ);
    const person = async (email: string, name: string) => {
      const [u] = await db.insert(s.users).values({ email, name, passwordHash, timezone: TZ, emailVerifiedAt: new Date() }).returning();
      await db.insert(s.userSettings).values({ userId: u.id, onboardedAt: new Date(), aiDecisionAt: new Date(), tourWebSeenAt: new Date(), tourIosSeenAt: new Date() });
      return u;
    };
    const admin = await person("admin@review.example.edu", "Review Admin");
    const student = await person("student@review.example.edu", "Sam Lee");
    const classmate = await person("classmate@review.example.edu", "Alex Kim");
    const banned = await person("banned@review.example.edu", "Robin Fox");
    await person("outsider@elsewhere.example.org", "No School");
    await db.insert(s.staffRoles).values({ userId: admin.id, role: "platform_admin", grantedBy: "cli" });

    // A calendar with a lecture series, meetings, an entry cancelled later and entries without a time.
    const at = (days: number, hour: number, minute = 0) => now.plus({ days }).set({ hour, minute }).toFormat("yyyyMMdd'T'HHmm'00'");
    const timed = (start: string, end?: string) => [`DTSTART;TZID=${TZ}:${start}`, ...(end ? [`DTEND;TZID=${TZ}:${end}`] : [])];
    const event = (uid: string, title: string, lines: string[]) => ["BEGIN:VEVENT", `UID:${uid}@review.example`, "DTSTAMP:20261201T000000Z", ...lines, `SUMMARY:${title} [DATA 101]`, "END:VEVENT"].join("\r\n");
    const feed = (cancelled: boolean) =>
      [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Review//EN",
        event("lecture", "Lecture", [...timed(at(1, 9, 30), at(1, 10, 50)), "RRULE:FREQ=WEEKLY;COUNT=6"]),
        event("lab", "Lab", timed(at(1, 9, 30), at(1, 10, 50))),
        event("meeting", "Project team meeting", timed(at(2, 23, 30), at(3, 0, 30))),
        event("talk", "Guest talk", timed(at(3, 12))),
        event("cancelled", "Discussion", [...timed(at(4, 14), at(4, 15)), ...(cancelled ? ["STATUS:CANCELLED"] : [])]),
        event("event-assignment-1", "Homework 3", timed(at(2, 17))),
        event("event-assignment-2", "Project proposal due", [`DTSTART;VALUE=DATE:${now.plus({ days: 5 }).toFormat("yyyyMMdd")}`]),
        event("event-assignment-3", "Reading response", timed(at(33, 17))),
        event("final", "Final exam", timed(at(12, 8), at(12, 11))),
        "END:VCALENDAR", "",
      ].join("\r\n");
    for (const cancelled of [false, true]) {
      const { candidates } = parseIcs(feed(cancelled), { timezone: TZ, now: now.toJSDate(), includeAllEvents: true });
      await ingestCandidates(db, student.id, candidates, { notify: false });
    }

    const [school] = await db.insert(s.chatInstitutions).values({ name: "Review University", emailDomains: ["review.example.edu"] }).returning();
    const year = upcomingTermYear("winter", now.toISODate()!);
    const room = async (courseCode: string, courseTitle: string) => {
      const [r] = await db
        .insert(s.chatRooms)
        .values({
          institutionId: school.id, courseCode, courseTitle, offeringKey: offeringKey(school.id, year, "winter", courseCode),
          termSeason: "winter", termYear: year, termLabel: `Winter ${year}`, endsOn: now.plus({ days: 80 }).toISODate()!,
        })
        .returning();
      return r;
    };
    const admit = async (u: s.User, roomId: string, displayName: string) => {
      const r = await requestAccess(db, u, roomId, { displayName, acceptRules: true, rulesVersion: CHAT_RULES_VERSION });
      await decideRequest(db, admin, r.access.request!.id, { action: "approve" });
    };

    const data = await room("DATA 101", "Data Science Tools");
    await admit(student, data.id, "Sam");
    await admit(classmate, data.id, "Alex");
    await admit(banned, data.id, "Robin");
    await sendMessage(db, classmate, data.id, { body: "Study group meets in the library on Thursday.", clientId: "reviewseed0001" });
    await sendMessage(db, student, data.id, { body: "I can join after the lab.", clientId: "reviewseed0002" });
    await admit(classmate, (await room("MATH 20", "Calculus")).id, "Alex");
    const history = await room("HIST 10", "World History");
    await admit(student, history.id, "Sam");
    const [member] = await db.select().from(s.chatMemberships).where(and(eq(s.chatMemberships.roomId, history.id), eq(s.chatMemberships.userId, student.id)));
    await moderateMember(db, admin, history.id, member.id, { type: "ban" });
    await createBan(db, admin, { email: banned.email, reason: "Spam" });

    console.log(`Password for every account: ${PASSWORD}
  student@review.example.edu       calendar, the DATA 101 chat, banned from HIST 10
  classmate@review.example.edu     the other member of DATA 101
  admin@review.example.edu         class chat administrator
  banned@review.example.edu        banned from class chats
  outsider@elsewhere.example.org   no school with chats
DATA 101 chat: ${data.id}`);
  } finally {
    await pool.end();
  }
}

await main();
