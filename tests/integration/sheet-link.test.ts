/**
 * A linked schedule sheet is checked like a course website: the first read goes to Review, then later
 * edits sync on their own. A row with an unclear date still waits for the student.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNotNull } from "drizzle-orm";
import { createTestDb, createUser } from "../helpers/db";
import { startMockServer } from "../helpers/mock-server";
import * as s from "../../src/server/db/schema";
import { googleSheetCsvUrl, isScheduleSheetUrl } from "../../src/server/adapters/web";
import { addWebSource, runSync } from "../../src/server/services/integrations";
import { commitBatch, getBatch } from "../../src/server/services/imports";
import { getCatalog } from "../../src/server/services/catalog";
import type { DB } from "../../src/server/db/client";

let db: DB;
let close: () => Promise<void>;
let srv: Awaited<ReturnType<typeof startMockServer>> | undefined;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  process.env.DR_TEST_ALLOW_PRIVATE = "1";
});
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await close();
});

describe("Google Sheets links", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd";
  it("reads the linked tab of a shared or published sheet as CSV", () => {
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv`);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=184`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=184`);
    expect(googleSheetCsvUrl(`https://docs.google.com/spreadsheets/u/1/d/${id}/edit?gid=7#gid=7`)).toBe(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=7`);
    expect(googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/e/2PACX-1vQabcdefghijklmnopqrstuvwxyz/pubhtml?gid=0&single=true")).toBe("https://docs.google.com/spreadsheets/d/e/2PACX-1vQabcdefghijklmnopqrstuvwxyz/pub?output=csv&gid=0&single=true");
  });
  it("leaves documents, other hosts and plain pages alone", () => {
    expect(googleSheetCsvUrl(`https://docs.google.com/document/d/${id}/edit`)).toBeNull();
    expect(googleSheetCsvUrl(`http://docs.google.com/spreadsheets/d/${id}/edit`)).toBeNull();
    expect(googleSheetCsvUrl(`https://docs.google.com.evil.example/spreadsheets/d/${id}/edit`)).toBeNull();
    expect(isScheduleSheetUrl("https://example.edu/course/schedule.csv")).toBe(true);
    expect(isScheduleSheetUrl("https://example.edu/course/schedule.html")).toBe(false);
  });
});

describe("a linked schedule sheet", () => {
  it("reviews the first read, then applies edits, adds new rows and holds unclear ones", async () => {
    const u = await createUser(db);
    let csv = "Title,Due date,Time\nLab 1,2027-01-15,17:00\nLab 2,2027-01-22,17:00";
    srv = await startMockServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8" });
      res.end(csv);
    });
    const { integration, batchId } = await addWebSource(db, u, `${srv.url}/schedule.csv`, { code: "BIO 101" }, { sheet: true });
    expect(integration.config.sheet).toBe(true);
    const first = await getBatch(db, u.id, batchId!);
    expect(first.items?.map((i) => i.candidate.title)).toEqual(["Lab 1", "Lab 2"]);
    expect(await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id))).toHaveLength(0);
    await commitBatch(db, u.id, batchId!);
    const catalog = await getCatalog(db, u);
    expect(catalog.find((c) => c.kind === "spreadsheet")?.connections.map((c) => c.id)).toEqual([integration.id]);
    expect(catalog.find((c) => c.kind === "web")?.connections).toEqual([]);

    // The instructor moves Lab 1, adds Lab 3, and types an ambiguous date for Lab 4.
    csv = "Title,Due date,Time\nLab 1,2027-01-16,17:00\nLab 2,2027-01-22,17:00\nLab 3,2027-01-29,17:00\nLab 4,2/3/2027,17:00";
    const r = await runSync(db, integration.id, u.id, "auto");
    expect(r.status).toBe("ok");
    const tasks = await db.select().from(s.tasks).where(eq(s.tasks.userId, u.id));
    const due = (t: string) => tasks.find((x) => x.title === t)?.dueAt?.toISOString();
    expect(due("Lab 1")).toBe("2027-01-17T01:00:00.000Z");
    expect(due("Lab 3")).toBe("2027-01-30T01:00:00.000Z");
    expect(tasks.find((x) => x.title === "Lab 4")).toBeUndefined();
    expect((await getBatch(db, u.id, r.batchId!)).items?.map((i) => i.candidate.title)).toEqual(["Lab 4"]);
    const alerts = await db.select().from(s.notifications).where(eq(s.notifications.userId, u.id));
    expect(alerts.some((n) => n.kind === "change" && /Lab 1/.test(n.title))).toBe(true);
    const [lab1Source] = await db.select().from(s.taskSources).where(and(eq(s.taskSources.userId, u.id), eq(s.taskSources.observedTitle, "Lab 1")));
    expect(lab1Source).toMatchObject({ sourceType: "schedule_table", sourceUrl: `${srv.url}/schedule.csv` });
    expect(lab1Source.evidence).toMatch(/^Row 2 · Lab 1/);

    // A row deleted from the sheet is marked removed at the source.
    csv = "Title,Due date,Time\nLab 1,2027-01-16,17:00\nLab 3,2027-01-29,17:00\nLab 4,2/3/2027,17:00";
    expect((await runSync(db, integration.id, u.id, "auto")).stats.removed).toBe(1);
    const removed = await db.select().from(s.taskSources).where(and(eq(s.taskSources.userId, u.id), isNotNull(s.taskSources.removedAt)));
    expect(removed.map((x) => x.observedTitle)).toEqual(["Lab 2"]);
  });

  it("explains a link that doesn't return the sheet instead of reading a sign-in page", async () => {
    const u = await createUser(db);
    srv = await startMockServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Sign in to continue</body></html>");
    });
    const { integration } = await addWebSource(db, u, `${srv.url}/schedule.csv`, undefined, { sheet: true });
    expect(integration.status).toBe("configuration_required");
    expect(integration.lastError).toMatch(/didn’t return a CSV or TSV/);
    await expect(addWebSource(db, u, `${srv.url}/course`, undefined, { sheet: true })).rejects.toThrow(/Google Sheets link/);
  });
});
