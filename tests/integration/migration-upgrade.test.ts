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
    const snapshot = async () => ({
      tasks: (await client.query("select * from tasks order by id")).rows,
      sources: (await client.query("select * from task_sources order by id")).rows,
      courses: (await client.query("select * from courses order by id")).rows,
      integrations: (await client.query("select id, user_id, kind, label, status, config, cursor, auto_sync from integrations order by id")).rows,
      terms: (await client.query("select id, user_id, name, start_date, end_date, week1_start, finals_start, finals_end, timezone from terms order by id")).rows,
    });
    const before = await snapshot();

    await migrate(db as never, { migrationsFolder: join(dir, "all") });

    expect(await snapshot()).toEqual(before);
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
});
