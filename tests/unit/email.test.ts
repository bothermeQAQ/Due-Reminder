import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanEmailBody, extractFromEmail, parsePastedEmail, parseRawEmail } from "../../src/server/adapters/email";

const tz = "America/Los_Angeles";
const load = (n: string) => parseRawEmail(readFileSync(`tests/fixtures/emails/${n}`));

describe("email parsing", () => {
  it("detects an extension relative to the email date and ignores the quoted old date", async () => {
    const e = await load("extension-with-quote.eml");
    const r = extractFromEmail(e, { sourceType: "email_file", messageKey: "eml:1", timezone: tz });
    expect(r.quotedRemoved).toBe(true);
    expect(r.intent).toBe("extension");
    expect(r.candidates).toHaveLength(1);
    const c = r.candidates[0];
    expect(c.title).toBe("Assignment 08");
    expect(c.course?.code).toBe("DSC 190");
    expect(c.dueAt).toBe("2026-11-30T07:59:00Z"); // Sunday Nov 29 (time inherited later from the task)
    expect(c.previousDueAt).toBe("2026-11-28T07:59:00Z");
    expect(c.inheritTime).toBe(true);
    expect(c.evidenceAt).toBe("2026-11-25T18:15:00Z");
    expect(c.evidence).not.toContain("November 27");
  });

  it("parses Canvas 'Assignment Due Date Changed' notifications", async () => {
    const r = extractFromEmail(await load("canvas-due-changed.eml"), { sourceType: "gmail", messageKey: "g:1", timezone: tz });
    expect(r.classification).toBe("canvas_notification");
    const c = r.candidates[0];
    expect(c.title).toBe("Homework 3: Shell Scripting");
    expect(c.intent).toBe("extension");
    expect(c.dueAt).toBe("2026-12-04T07:59:00Z");
    expect(c.crossKeys).toEqual(["canvas:canvas.example.edu:assignment:501"]);
    expect(c.course?.code).toBe("DSC 190");
  });

  it("parses Canvas 'Assignment Created' notifications", async () => {
    const r = extractFromEmail(await load("canvas-created.eml"), { sourceType: "gmail", messageKey: "g:2", timezone: tz });
    const c = r.candidates[0];
    expect(c.title).toBe("Project Proposal");
    expect(c.intent).toBe("new");
    expect(c.dueAt).toBe("2026-11-07T07:59:00Z");
    expect(c.course?.code).toBe("MATH 18");
  });

  it("marks Gradescope submission receipts as submitted (no due date invented)", async () => {
    const r = extractFromEmail(await load("gradescope-receipt.eml"), { sourceType: "gmail", messageKey: "g:3", timezone: tz });
    expect(r.classification).toBe("gradescope");
    const c = r.candidates[0];
    expect(c.sourceType).toBe("gradescope_email");
    expect(c.submissionStatus).toBe("submitted");
    expect(c.title).toBe("Homework 3: Shell Scripting");
    expect(c.dueAt ?? null).toBeNull();
    expect(c.crossKeys).toEqual(["gradescope:assignment:9001"]);
  });

  it("unwraps forwarded messages and uses the original Date as reference", async () => {
    const r = extractFromEmail(await load("forwarded-midterm.eml"), { sourceType: "email_file", messageKey: "eml:2", timezone: tz });
    const c = r.candidates[0];
    expect(c.type).toBe("midterm");
    expect(c.course?.code).toBe("COGS 108");
    expect(c.startAt).toBe("2026-11-18T01:00:00Z");
    expect(c.endAt).toBe("2026-11-18T02:20:00Z");
    expect(c.intent).toBe("extension");
  });

  it("strips Gmail HTML quotes and detects cancellations", async () => {
    const r = extractFromEmail(await load("html-quoted.eml"), { sourceType: "email_file", messageKey: "eml:3", timezone: tz });
    expect(r.intent).toBe("cancellation");
    const c = r.candidates[0];
    expect(c.title).toBe("Quiz 4");
    expect(c.intent).toBe("cancellation");
    expect(c.dueAt ?? null).toBeNull(); // the quoted Friday 10 AM is not used
  });

  it("never uses the send date as a deadline", async () => {
    const e = parsePastedEmail("Subject: hello\nDate: Wed, 25 Nov 2026 10:00:00 -0800\n\nSee you in class! Thanks for coming to office hours.", new Date());
    const r = extractFromEmail(e, { sourceType: "email_text", messageKey: "t:1", timezone: tz });
    expect(r.candidates).toHaveLength(0);
  });

  it("cleanEmailBody removes '>' quoted lines and signatures", () => {
    const c = cleanEmailBody("New info here.\n-- \nProf X\n> old stuff", null);
    expect(c.latest).toBe("New info here.");
  });
});
