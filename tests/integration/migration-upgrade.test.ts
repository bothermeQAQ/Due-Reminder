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
    // Columns added after this release are checked on their own below.
    const later = new Set(["late_all_day", "observed_late_all_day"]);
    const existing = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !later.has(k))));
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
    // An existing late deadline is not marked date-only: nothing is inferred from the stored time.
    expect((await client.query("select late_all_day from tasks")).rows).toEqual([{ late_all_day: false }]);
    expect((await client.query("select observed_late_all_day from task_sources")).rows).toEqual([{ observed_late_all_day: null }]);
    expect((await client.query("select allow_ai_processing, allow_ai_for_gmail from user_settings")).rows).toEqual([{ allow_ai_processing: false, allow_ai_for_gmail: false }]);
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

  // Production ran 1.2's two account migrations in the other order, the later one stamped 1796510612588
  // (docs/ACCOUNTS.md). Drizzle skips anything older than a database's newest migration, so every migration
  // after them must be newer.
  it("stamps every later migration after the newest one production ran", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ tag: string; when: number }> };
    const after = journal.entries.slice(journal.entries.findIndex((e) => e.tag === "0007_auth_identities") + 1);
    expect(after.map((e) => e.tag)).toContain("0008_late_all_day");
    for (const e of after) expect(e.when).toBeGreaterThan(1796510612588);
  });

  // Drizzle applies only migrations newer than the last one a database ran, so 1.2's migration must sort
  // after 1.1's or a 1.1 database would skip it.
  it.each([
    ["1.0", "0005_release_consent"],
    ["1.1", "0006_ai_consent_choice"],
  ])("upgrades the released %s database to V1.2 accounts without changing anyone's data", async (version, released) => {
    cpSync("drizzle", join(dir, version), { recursive: true });
    const journalPath = join(dir, version, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const cut = journal.entries.findIndex((e) => e.tag === released);
    expect(cut).toBeGreaterThanOrEqual(0);
    journal.entries = journal.entries.slice(0, cut + 1);
    writeFileSync(journalPath, JSON.stringify(journal));

    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db as never, { migrationsFolder: join(dir, version) });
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
