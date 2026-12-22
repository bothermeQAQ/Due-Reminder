/**
 * Upgrading a database that already holds users' data: migrations up to the previous release first,
 * representative rows next, then the new migrations. Nothing that existed may change or disappear.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it } from "vitest";

const PREVIOUS_RELEASE = "0003_course_merges";
/**
 * Columns added since: deadline precision in the corrected 1.1 (0007_deadline_precision), a task's requirement
 * and the AI notice in 1.2 (0008). The comparisons below cover everything that existed before them.
 */
const ADDED = new Set(["late_all_day", "observed_all_day", "observed_late_all_day", "old_all_day", "new_all_day", "current_all_day", "proposed_all_day", "requirement"]);
const existing = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !ADDED.has(k))));

describe("migration from the previous release", () => {
  const dir = mkdtempSync(join(tmpdir(), "dr-migrations-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("adds the shared intelligence tables without touching existing rows", async () => {
    cpSync("drizzle", join(dir, "all"), { recursive: true });
    cpSync("drizzle", join(dir, "old"), { recursive: true });
    const journalPath = join(dir, "old", "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const cut = journal.entries.findIndex((e) => e.tag === PREVIOUS_RELEASE);
    expect(cut).toBeGreaterThanOrEqual(0);
    journal.entries = journal.entries.slice(0, cut + 1);
    writeFileSync(journalPath, JSON.stringify(journal));

    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db as never, { migrationsFolder: join(dir, "old") });

    await client.exec(`
      insert into users (id, email, name, timezone) values ('00000000-0000-4000-8000-000000000001', 'student@example.edu', 'Student', 'America/Los_Angeles');
      insert into user_settings (user_id, allow_ai_processing, allow_ai_for_gmail) values ('00000000-0000-4000-8000-000000000001', true, true);
      insert into terms (id, user_id, name, start_date, end_date, week1_start, finals_start, finals_end, timezone)
        values ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'Fall 2026', '2026-09-24', '2026-12-12', '2026-09-28', '2026-12-05', '2026-12-12', 'America/Los_Angeles');
      insert into courses (id, user_id, term_id, code, name) values ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a1', 'DSC 190', 'Tools');
      insert into integrations (id, user_id, kind, label, status, config, cursor)
        values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-000000000001', 'web', 'DSC 190', 'connected', '{"url":"https://github.com/dsc-courses/dsc190-tools-2026-fa","reviewed":true}', '{"hashes":{"a":"b"}}');
      insert into tasks (id, user_id, course_id, term_id, title, normalized_title, type, due_at, all_day, date_status, status, lifecycle, confidence, due_locked_by_user)
        values ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Quiz', 'quiz', 'quiz', '2026-10-03T06:59:00Z', true, 'time_assumed', 'open', 'active', 0.7, true);
      insert into task_sources (task_id, user_id, source_type, external_id, integration_id, confidence)
        values ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-000000000001', 'github', 'gh:dsc-courses/dsc190-tools-2026-fa:quiz', '00000000-0000-4000-8000-0000000000e1', 0.7);
    `);
    const snapshot = async () => ({
      tasks: existing((await client.query<Record<string, unknown>>("select * from tasks order by id")).rows),
      sources: existing((await client.query<Record<string, unknown>>("select * from task_sources order by id")).rows),
      courses: (await client.query("select * from courses order by id")).rows,
      integrations: (await client.query("select id, user_id, kind, label, status, config, cursor, auto_sync from integrations order by id")).rows,
      terms: (await client.query("select id, user_id, name, start_date, end_date, week1_start, finals_start, finals_end, timezone from terms order by id")).rows,
    });
    const before = await snapshot();

    await migrate(db as never, { migrationsFolder: join(dir, "all") });

    expect(await snapshot()).toEqual(before);
    expect((await client.query("select allow_ai_processing, allow_ai_for_gmail, ai_notice from user_settings")).rows).toEqual([{ allow_ai_processing: false, allow_ai_for_gmail: false, ai_notice: null }]);
    const added = await client.query<{ public_source_id: string | null; holidays: unknown }>("select i.public_source_id, t.holidays from integrations i, terms t");
    expect(added.rows).toEqual([{ public_source_id: null, holidays: null }]);
    for (const table of ["course_offerings", "public_sources", "source_versions", "extraction_runs", "source_obligations"]) {
      const r = await client.query<{ n: number }>(`select count(*)::int as n from ${table}`);
      expect(r.rows[0].n).toBe(0);
    }
    // Running the migrations again changes nothing.
    await migrate(db as never, { migrationsFolder: join(dir, "all") });
    expect(await snapshot()).toEqual(before);
    await client.close();
  });

  // Production ran 1.2's account migrations early (docs/PRODUCTION_INFRASTRUCTURE.md); the newest is stamped
  // 1796510612588. Drizzle skips anything older than a database's newest migration.
  // Production has since run 0007 (1796538828229), so 1.2's migration must be stamped after that one.
  it("stamps each release's new migration after the newest one production ran", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ tag: string; when: number }> };
    const added = journal.entries.slice(journal.entries.findIndex((e) => e.tag === "0006_ai_consent_choice") + 1);
    expect(added.map((e) => e.tag)).toEqual(["0007_deadline_precision", "0008_optional_work_and_ai_notice", "0009_signup_codes", "0010_auth_identities", "0011_class_chat", "0012_chat_sections", "0013_first_run_tour"]);
    for (const e of added) expect(e.when).toBeGreaterThan(1796510612588);
    for (let i = 1; i < added.length; i++) expect(added[i].when).toBeGreaterThan(added[i - 1].when);
    expect(added[1].when).toBeGreaterThan(1796538828229);
  });

  it("fills deadline precision for a 1.1 database from recorded facts, changing nothing that existed", async () => {
    cpSync("drizzle", join(dir, "v11"), { recursive: true });
    const journalPath = join(dir, "v11", "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === "0006_ai_consent_choice") + 1);
    writeFileSync(journalPath, JSON.stringify(journal));
    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db as never, { migrationsFolder: join(dir, "v11") });
    const U = "00000000-0000-4000-8000-000000000201";
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    // Tasks 1-4 (Los Angeles): late deadlines at 11:59 PM, Dec 10 (07:59Z) unless noted.
    const task = (n: number, due: string, allDay: boolean, late: string | null) =>
      `insert into tasks (id, user_id, title, normalized_title, type, due_at, all_day, late_due_at, date_status, status, lifecycle, confidence, timezone)
       values ('${id(n)}', '${U}', 'T${n}', 't${n}', 'project', '${due}', ${allDay}, ${late ? `'${late}'` : "null"}, '${allDay ? "time_assumed" : "confirmed"}', 'open', 'active', 0.9, 'America/Los_Angeles');`;
    const source = (n: number, task: number, type: string, due: string | null, late: string | null, status: string | null, evidence = "x") =>
      `insert into task_sources (id, task_id, user_id, source_type, external_id, observed_due_at, observed_late_due_at, observed_date_status, evidence, confidence)
       values ('${id(n)}', '${id(task)}', '${U}', '${type}', 'e${n}', ${due ? `'${due}'` : "null"}, ${late ? `'${late}'` : "null"}, ${status ? `'${status}'` : "null"}, '${evidence}', 0.9);`;
    const change = (n: number, task: number, field: string, from: string | null, to: string | null, kind: string, type: string) =>
      `insert into task_changes (id, user_id, task_id, field, old_value, new_value, kind, source_type, evidence) values ('${id(n)}', '${U}', '${id(task)}', '${field}', ${from ? `'${from}'` : "null"}, ${to ? `'${to}'` : "null"}, '${kind}', '${type}', 'x');`;
    await client.exec(`
      insert into users (id, email, name, timezone) values ('${U}', 'student@example.edu', 'Student', 'America/Los_Angeles');
      ${task(1, "2026-12-10T07:59:00Z", true, "2026-12-11T07:59:00Z")}
      ${source(11, 1, "github", "2026-12-10T07:59:00Z", "2026-12-11T07:59:00Z", "time_assumed")}
      ${task(2, "2026-12-10T07:59:00Z", false, "2026-12-11T07:59:00Z")}
      ${source(21, 2, "gradescope_import", "2026-12-10T07:59:00Z", "2026-12-11T07:59:00Z", "confirmed")}
      ${task(3, "2026-12-10T07:59:00Z", true, "2026-12-11T07:59:00Z")}
      ${source(31, 3, "syllabus_text", "2026-12-10T07:59:00Z", "2026-12-11T07:59:00Z", "time_assumed")}
      ${change(32, 3, "late_due_at", "2026-12-12T07:59:00Z", "2026-12-11T07:59:00Z", "user", "manual")}
      ${task(4, "2026-12-10T07:59:00Z", false, "2026-12-11T07:59:00Z")}
      ${source(41, 4, "manual", "2026-12-10T07:59:00Z", null, "confirmed")}
      ${task(5, "2026-12-11T01:00:00Z", false, "2026-12-11T17:00:00Z")}
      ${source(51, 5, "web", "2026-12-11T01:00:00Z", "2026-12-11T17:00:00Z", "confirmed")}
      ${task(6, "2026-10-03T07:00:00Z", true, null)}
      ${source(61, 6, "canvas_ics", "2026-10-03T07:00:00Z", null, "confirmed", "Midterm — Sat Oct 3, 2026 (all day)")}
      ${change(71, 1, "due_at", "2026-12-09T07:59:00Z", "2026-12-10T07:59:00Z", "auto", "github")}
      ${change(72, 2, "due_at", "2026-12-09T07:59:00Z", "2026-12-10T07:59:00Z", "auto", "canvas_api")}
      ${change(73, 5, "due_at", "2026-12-10T01:00:00Z", "2026-12-11T01:00:00Z", "auto", "web")}
      ${change(74, 1, "lifecycle", "active", "cancelled", "auto", "github")}
      insert into task_conflicts (id, user_id, task_id, field, current_value, proposed_value, source_id, source_type, reason)
        values ('${id(81)}', '${U}', '${id(1)}', 'due_at', '2026-12-10T07:59:00Z', '2026-12-12T07:59:00Z', '${id(11)}', 'github', 'x'),
               ('${id(82)}', '${U}', '${id(2)}', 'due_at', '2026-12-10T07:59:00Z', '2026-12-12T07:59:00Z', '${id(21)}', 'gradescope_import', 'x');
      update tasks set due_source_id = '${id(11)}' where id = '${id(1)}';
    `);
    const snapshot = async () => Object.fromEntries(await Promise.all(["tasks", "task_sources", "task_changes", "task_conflicts"].map(async (t) =>
      [t, existing((await client.query<Record<string, unknown>>(`select * from ${t} order by id`)).rows)] as const)));
    const before = await snapshot();

    await migrate(db as never, { migrationsFolder: "drizzle" });

    expect(await snapshot()).toEqual(before);
    const flags = async (table: string, cols: string) => Object.fromEntries((await client.query<Record<string, unknown>>(`select id, ${cols} from ${table} order by id`)).rows.map(({ id: key, ...rest }) => [Number(String(key).slice(-12)), rest]));
    expect(await flags("tasks", "late_all_day")).toEqual({
      1: { late_all_day: true }, // a repository gave the date only
      2: { late_all_day: false }, // Gradescope states its times
      3: { late_all_day: false }, // the student set this late deadline
      4: { late_all_day: false }, // no source gave it
      5: { late_all_day: false }, // 9:00 AM was stated
      6: { late_all_day: false },
    });
    expect(await flags("task_sources", "observed_all_day, observed_late_all_day")).toEqual({
      11: { observed_all_day: true, observed_late_all_day: true },
      21: { observed_all_day: false, observed_late_all_day: false },
      31: { observed_all_day: true, observed_late_all_day: true },
      41: { observed_all_day: false, observed_late_all_day: null },
      51: { observed_all_day: false, observed_late_all_day: false },
      61: { observed_all_day: true, observed_late_all_day: null },
    });
    expect(await flags("task_changes", "old_all_day, new_all_day")).toEqual({
      32: { old_all_day: true, new_all_day: false }, // was 11:59 PM with nothing to say a time was stated; now the student's own (1.1's late deadline always had a time)
      71: { old_all_day: true, new_all_day: true },
      72: { old_all_day: false, new_all_day: false }, // Canvas states its times
      73: { old_all_day: false, new_all_day: false }, // 5:00 PM can only have been stated
      74: { old_all_day: null, new_all_day: null },
    });
    expect(await flags("task_conflicts", "current_all_day, proposed_all_day")).toEqual({
      81: { current_all_day: true, proposed_all_day: true },
      82: { current_all_day: false, proposed_all_day: false },
    });
    // Existing work stays required, and an earlier AI answer no longer counts as consent to the current notice.
    expect((await client.query("select distinct requirement from tasks")).rows).toEqual([{ requirement: "required" }]);
    // Running the migrations again changes nothing.
    const after = await client.query("select * from tasks order by id");
    await migrate(db as never, { migrationsFolder: "drizzle" });
    expect((await client.query("select * from tasks order by id")).rows).toEqual(after.rows);
    await client.close();
  });

  // Class chats (0011) only add tables. From production's 1.2 database (0008) and from 2.0 before chats (0010), nothing
  // that existed changes, the new tables start empty, and deleting an account still removes what it owns.
  for (const from of ["0008_optional_work_and_ai_notice", "0010_auth_identities"]) {
    it(`adds class chats to a populated database at ${from} without changing anyone's data`, async () => {
      const folder = join(dir, `chat-${from}`);
      cpSync("drizzle", folder, { recursive: true });
      const journalPath = join(folder, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
      const cut = journal.entries.findIndex((e) => e.tag === from);
      expect(cut).toBeGreaterThanOrEqual(0);
      journal.entries = journal.entries.slice(0, cut + 1);
      writeFileSync(journalPath, JSON.stringify(journal));

      const client = new PGlite();
      const db = drizzle(client);
      await migrate(db as never, { migrationsFolder: folder });
      const U = "00000000-0000-4000-8000-000000000301";
      const V = "00000000-0000-4000-8000-000000000302";
      await client.exec(`
        insert into users (id, email, name, timezone) values ('${U}', 'ana@example.edu', 'Ana', 'America/Los_Angeles'), ('${V}', 'ben@example.edu', 'Ben', 'America/New_York');
        insert into user_settings (user_id) values ('${U}'), ('${V}');
        insert into sessions (id, user_id, expires_at, user_agent) values ('session-a', '${U}', now() + interval '20 days', 'DueReminder/1.2');
        insert into terms (id, user_id, name, start_date, end_date, week1_start, finals_start, finals_end, timezone)
          values ('00000000-0000-4000-8000-0000000003a1', '${U}', 'Fall 2026', '2026-09-24', '2026-12-12', '2026-09-28', '2026-12-05', '2026-12-12', 'America/Los_Angeles');
        insert into courses (id, user_id, term_id, code, name) values ('00000000-0000-4000-8000-0000000003c1', '${U}', '00000000-0000-4000-8000-0000000003a1', 'DSC 190', 'Tools');
        insert into tasks (id, user_id, course_id, term_id, title, normalized_title, type, due_at, all_day, date_status, status, lifecycle, confidence)
          values ('00000000-0000-4000-8000-0000000003f1', '${U}', '00000000-0000-4000-8000-0000000003c1', '00000000-0000-4000-8000-0000000003a1', 'Project 1', 'project 1', 'project', '2026-10-10T06:59:00Z', false, 'confirmed', 'open', 'active', 0.9);
        insert into notifications (id, user_id, task_id, kind, title, body, url, dedupe_key)
          values ('00000000-0000-4000-8000-0000000003d1', '${U}', '00000000-0000-4000-8000-0000000003f1', 'reminder', 'Project 1', 'Due tomorrow', '/tasks/x', 'reminder:x:1440');
      `);
      const tables = ["users", "user_settings", "sessions", "terms", "courses", "tasks", "notifications"];
      const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await client.query(`select * from ${t} order by 1`)).rows] as const)));
      const before = await snapshot();

      await migrate(db as never, { migrationsFolder: "drizzle" });

      const after = await snapshot();
      // Migrations after 0008 add columns to some of these tables: everything that was there is unchanged.
      for (const t of tables) {
        const rows = after[t] as Array<Record<string, unknown>>;
        const old = before[t] as Array<Record<string, unknown>>;
        expect(rows.map((r) => Object.fromEntries(Object.keys(old[0] ?? {}).map((k) => [k, r[k]])))).toEqual(old);
      }
      const chatTables = ["chat_institutions", "chat_rooms", "chat_memberships", "chat_applications", "chat_messages", "chat_reports", "chat_blocks", "chat_bans", "chat_moderation_actions", "chat_course_links", "staff_roles"];
      for (const t of chatTables) expect((await client.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n).toBe(0);
      // Running the migrations again changes nothing.
      await migrate(db as never, { migrationsFolder: "drizzle" });
      expect(await snapshot()).toEqual(after);

      // One room per school, term and course code.
      await client.exec(`
        insert into chat_institutions (id, name, email_domains) values ('00000000-0000-4000-8000-0000000003b1', 'Example University', '["example.edu"]');
        insert into chat_rooms (id, institution_id, offering_key, course_code, term_season, term_year, term_label, ends_on, last_event_seq)
          values ('00000000-0000-4000-8000-0000000003e1', '00000000-0000-4000-8000-0000000003b1', 'k|2026-fall|DSC 190', 'DSC 190', 'fall', 2026, 'Fall 2026', '2026-12-12', 1);
      `);
      await expect(client.exec(`insert into chat_rooms (institution_id, offering_key, course_code, term_season, term_year, term_label, ends_on) values ('00000000-0000-4000-8000-0000000003b1', 'k|2026-fall|DSC 190', 'DSC 190', 'fall', 2026, 'Fall 2026', '2026-12-12')`)).rejects.toThrow();
      await client.exec(`
        insert into chat_memberships (id, room_id, user_id, display_name, verified_via, verified_at, verified_until, verified_email)
          values ('00000000-0000-4000-8000-000000000391', '00000000-0000-4000-8000-0000000003e1', '${U}', 'Ana', 'manual', now(), now() + interval '30 days', 'ana@example.edu'),
                 ('00000000-0000-4000-8000-000000000392', '00000000-0000-4000-8000-0000000003e1', '${V}', 'Ben', 'manual', now(), now() + interval '30 days', 'ben@example.edu');
        insert into chat_applications (room_id, user_id, reference, display_name, school_email, rules_version, rules_accepted_at, status)
          values ('00000000-0000-4000-8000-0000000003e1', '${U}', 'DR-AAAA-BBBB', 'Ana', 'ana@example.edu', 'class-chat-rules-v1', now(), 'approved');
        insert into chat_messages (id, room_id, member_id, author_id, seq, changed_seq, body, client_id)
          values ('00000000-0000-4000-8000-000000000381', '00000000-0000-4000-8000-0000000003e1', '00000000-0000-4000-8000-000000000391', '${U}', 1, 1, 'Hi', 'c1');
        insert into chat_reports (room_id, message_id, reporter_id, subject_user_id, reason, message_snapshot)
          values ('00000000-0000-4000-8000-0000000003e1', '00000000-0000-4000-8000-000000000381', '${V}', '${U}', 'spam', 'Hi');
        insert into chat_blocks (blocker_id, blocked_id, blocked_name) values ('${U}', '${V}', 'Ben'), ('${V}', '${U}', 'Ana');
        insert into chat_bans (user_id, email_hash, reason) values ('${U}', 'fingerprint', 'spam');
        insert into chat_course_links (user_id, course_id, room_id) values ('${U}', '00000000-0000-4000-8000-0000000003c1', '00000000-0000-4000-8000-0000000003e1');
        insert into staff_roles (user_id, role, granted_by) values ('${U}', 'platform_admin', 'cli');
        insert into chat_moderation_actions (actor_id, action, room_id, target_user_id) values ('${V}', 'member.remove', '00000000-0000-4000-8000-0000000003e1', '${U}');
      `);
      await client.exec(`delete from users where id = '${U}'`);
      const count = async (sql: string) => (await client.query<{ n: number }>(sql)).rows[0].n;
      expect(await count(`select count(*)::int as n from chat_memberships where user_id = '${U}'`)).toBe(0);
      expect(await count(`select count(*)::int as n from chat_applications`)).toBe(0);
      expect(await count(`select count(*)::int as n from chat_blocks`)).toBe(0);
      expect(await count(`select count(*)::int as n from chat_course_links`)).toBe(0);
      expect(await count(`select count(*)::int as n from staff_roles`)).toBe(0);
      // Rows other people need stay without the account: the message loses its author, the report and log their subject,
      // and the ban keeps only its fingerprint.
      expect((await client.query("select author_id, member_id from chat_messages")).rows).toEqual([{ author_id: null, member_id: null }]);
      expect((await client.query("select reporter_id, subject_user_id from chat_reports")).rows).toEqual([{ reporter_id: V, subject_user_id: null }]);
      expect((await client.query("select user_id, email_hash from chat_bans")).rows).toEqual([{ user_id: null, email_hash: "fingerprint" }]);
      expect((await client.query("select actor_id, target_user_id from chat_moderation_actions")).rows).toEqual([{ actor_id: V, target_user_id: null }]);
      expect(await count(`select count(*)::int as n from chat_memberships where user_id = '${V}'`)).toBe(1);
      // A school with rooms can't be deleted by accident.
      await expect(client.exec(`delete from chat_institutions`)).rejects.toThrow();
      await client.close();
    });
  }

  it("doesn't show the tour to people already using the app, and does to accounts still in setup", async () => {
    const folder = join(dir, "tour");
    cpSync("drizzle", folder, { recursive: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === "0013_first_run_tour"));
    writeFileSync(journalPath, JSON.stringify(journal));
    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db as never, { migrationsFolder: folder });
    const [using, inSetup] = ["00000000-0000-4000-8000-000000000401", "00000000-0000-4000-8000-000000000402"];
    await client.exec(`
      insert into users (id, email) values ('${using}', 'ana@example.edu'), ('${inSetup}', 'ben@example.edu');
      insert into user_settings (user_id, onboarded_at, digest_hour) values ('${using}', now() - interval '30 days', 6), ('${inSetup}', null, 9);
    `);
    const old = async () => (await client.query("select user_id, onboarded_at, digest_hour, updated_at from user_settings order by user_id")).rows;
    const before = await old();
    await migrate(db as never, { migrationsFolder: "drizzle" });
    expect(await old()).toEqual(before);
    expect((await client.query("select tour_web_seen_at is not null as web, tour_ios_seen_at is not null as ios from user_settings order by user_id")).rows).toEqual([{ web: true, ios: true }, { web: false, ios: false }]);
    await client.close();
  });

  it("upgrades the released 1.0 database (0005) to 2.0's account tables without changing anyone's data", async () => {
    const released = "0005_release_consent";
    cpSync("drizzle", join(dir, "v10"), { recursive: true });
    const journalPath = join(dir, "v10", "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === released) + 1);
    writeFileSync(journalPath, JSON.stringify(journal));

    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db as never, { migrationsFolder: join(dir, "v10") });
    await client.exec(`
      insert into users (id, email, name, password_hash, timezone) values ('00000000-0000-4000-8000-000000000101', 'Student@Example.edu', 'Student', 'scrypt$16384$8$1$c2FsdA$aGFzaA', 'America/Los_Angeles');
      insert into user_settings (user_id) values ('00000000-0000-4000-8000-000000000101');
      insert into sessions (id, user_id, expires_at, user_agent) values ('session-hash', '00000000-0000-4000-8000-000000000101', now() + interval '20 days', 'DueReminder/1.0');
      insert into password_resets (id, user_id, expires_at) values ('reset-hash', '00000000-0000-4000-8000-000000000101', now() + interval '1 hour');
      insert into oauth_states (state, user_id, provider, code_verifier, expires_at) values ('gmail-state', '00000000-0000-4000-8000-000000000101', 'gmail', 'verifier', now() + interval '10 minutes');
      insert into integrations (id, user_id, kind, label, status, config, secret_enc) values ('00000000-0000-4000-8000-0000000001e1', '00000000-0000-4000-8000-000000000101', 'canvas_api', 'Canvas API (canvas.example.edu)', 'connected', '{"baseUrl":"https://canvas.example.edu","mode":"token"}', 'v1:encrypted');
    `);
    const snapshot = async () => ({
      users: (await client.query("select id, email, name, password_hash, timezone, is_demo, created_at from users order by id")).rows,
      sessions: (await client.query("select * from sessions order by id")).rows,
      resets: (await client.query("select * from password_resets order by id")).rows,
      states: (await client.query("select state, user_id, provider, code_verifier, integration_id, expires_at from oauth_states order by state")).rows,
      integrations: (await client.query("select id, user_id, kind, label, status, config, secret_enc from integrations order by id")).rows,
    });
    const before = await snapshot();

    await migrate(db as never, { migrationsFolder: join(dir, "all") });

    expect(await snapshot()).toEqual(before);
    // Existing accounts start unverified and with no linked providers; nothing is inferred from the email.
    expect((await client.query("select email_verified_at from users")).rows).toEqual([{ email_verified_at: null }]);
    expect((await client.query("select count(*)::int as n from user_identities")).rows).toEqual([{ n: 0 }]);
    // Sign-in flows that start signed out can be stored now.
    await client.exec(`insert into oauth_states (state, provider, data, expires_at) values ('signin-state', 'signin-google', '{"mode":"login"}', now() + interval '10 minutes')`);
    // Deleting the account still removes everything it owns.
    await client.exec(`insert into user_identities (user_id, provider, subject) values ('00000000-0000-4000-8000-000000000101', 'google', 'g-1')`);
    await client.exec(`delete from users where id = '00000000-0000-4000-8000-000000000101'`);
    expect((await client.query("select (select count(*) from user_identities)::int + (select count(*) from sessions)::int + (select count(*) from integrations)::int as n")).rows).toEqual([{ n: 0 }]);
    await client.close();
  });
});
