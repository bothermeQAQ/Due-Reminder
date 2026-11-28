/**
 * Canvas Calendar Feed (ICS) adapter — also handles any standards-compliant .ics file.
 *
 * Canvas specifics verified in instructure/canvas-lms (app/models/calendar_event.rb):
 *   UID  event-assignment-<id> | event-calendar-event-<id> | event-sub-assignment-<id> | event-assignment-override-<id>
 *   SUMMARY "<title> [<course_code>]"
 *   URL  https://<host>/calendar?include_contexts=course_<cid>&…#assignment_<aid>
 *   feed window: 30 days back … 366 days ahead
 *
 * All-day assignments (app/models/abstract_assignment.rb `all_day_interpretation`): Canvas marks an
 * assignment `all_day` when its due time is exactly 23:59 in the time zone of whoever set the date, and
 * the feed then exports it as `DTSTART;VALUE=DATE`. So in a real feed most "11:59 PM" assignments arrive
 * date-only. We turn them back into 11:59 PM in the *course's* time zone (term time zone), not the
 * viewer's — a student travelling abroad still sees the deadline at the right instant.
 */
import ICAL from "ical.js";
import { DateTime } from "luxon";
import { EXAM_SUPPORT, inferType, stripCourseSuffix } from "../core/normalize";
import type { AdapterResult, Candidate, SourceType, TaskType } from "../core/types";
import { FetchError, safeFetch } from "../security/safe-fetch";

const CANVAS_UID = /^event-(assignment-override|sub-assignment|assignment|calendar-event)-(\d+)$/;
const ACADEMIC_EVENT = /\b(exam|midterm|final|quiz|test|due|deadline|presentation|project|paper|essay|lab|homework|hw\s*\d|assignment|submission|report|proposal|milestone)\b/i;

export interface IcsParseOptions {
  /** The user's time zone: floating times and display. */
  timezone: string;
  /** Where the course runs (term time zone). Used for Canvas date-only assignments. Defaults to `timezone`. */
  courseTimezone?: string;
  now?: Date;
  sourceType?: SourceType;
  /** Include non-assignment calendar events that don't look like deadlines/exams (lectures etc.). */
  includeAllEvents?: boolean;
  /** Expand recurring events within this window (defaults to Canvas' -30d…+366d). */
  windowDays?: { back: number; ahead: number };
}

function timeToDateTime(t: ICAL.Time, zone: string): { dt: DateTime; allDay: boolean } {
  if (t.isDate) {
    return { dt: DateTime.fromObject({ year: t.year, month: t.month, day: t.day, hour: 23, minute: 59 }, { zone }), allDay: true };
  }
  const tzid = (t as unknown as { timezone?: string }).timezone || t.zone?.tzid;
  const obj = { year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second };
  if (tzid === "Z" || tzid === "UTC" || t.zone === ICAL.Timezone.utcTimezone) {
    return { dt: DateTime.fromObject(obj, { zone: "utc" }).setZone(zone), allDay: false };
  }
  if (tzid && tzid !== "floating") {
    const probe = DateTime.fromObject(obj, { zone: tzid });
    if (probe.isValid) return { dt: probe.setZone(zone), allDay: false };
    // Non-IANA TZID (e.g. "Pacific Standard Time") with a VTIMEZONE: let ical.js convert.
    if (t.zone && t.zone !== ICAL.Timezone.localTimezone) return { dt: DateTime.fromSeconds(t.toUnixTime(), { zone }), allDay: false };
  }
  // Floating time → interpret in the user's timezone.
  return { dt: DateTime.fromObject(obj, { zone }), allDay: false };
}

function iso(dt: DateTime | null | undefined): string | null {
  return dt && dt.isValid ? dt.toUTC().toISO({ suppressMilliseconds: true }) : null;
}

export function parseIcs(text: string, opts: IcsParseOptions): AdapterResult {
  const sourceType = opts.sourceType ?? "canvas_ics";
  const now = DateTime.fromJSDate(opts.now ?? new Date());
  const warnings: string[] = [];
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2048))) throw new Error("This doesn't look like an iCalendar (.ics) file.");
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(text));
  } catch (e) {
    throw new Error(`Could not parse the calendar file: ${(e as Error).message}`);
  }
  for (const vtz of root.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(vtz);
    } catch {
      /* ignore malformed timezone */
    }
  }
  const calName = String(root.getFirstPropertyValue("x-wr-calname") ?? "");
  const vevents = root.getAllSubcomponents("vevent");
  // Group recurrence exceptions with their master.
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const v of vevents) {
    const ev = new ICAL.Event(v);
    if (!ev.uid) continue;
    if (v.hasProperty("recurrence-id")) exceptions.push(ev);
    else masters.set(ev.uid, ev);
  }
  for (const ex of exceptions) masters.get(ex.uid)?.relateException(ex);

  const windowBack = opts.windowDays?.back ?? 30;
  const windowAhead = opts.windowDays?.ahead ?? 366;
  const winStart = now.minus({ days: windowBack });
  const winEnd = now.plus({ days: windowAhead });
  const candidates: Candidate[] = [];
  let isCanvas = /canvas/i.test(calName);
  let skippedNonAcademic = 0;

  for (const ev of masters.values()) {
    const uid = ev.uid;
    const cm = uid.match(CANVAS_UID);
    if (cm) isCanvas = true;
    const rawUrl = String(ev.component.getFirstPropertyValue("url") ?? "");
    let host: string | null = null;
    let courseId: string | null = null;
    let assignmentId: string | null = null;
    try {
      if (rawUrl) {
        const u = new URL(rawUrl);
        host = u.host;
        courseId = u.searchParams.get("include_contexts")?.match(/course_(\d+)/)?.[1] ?? null;
        assignmentId = u.hash.match(/#assignment_(\d+)/)?.[1] ?? null;
      }
    } catch {
      /* not a URL */
    }
    const kind = cm?.[1] ?? "generic";
    if ((kind === "assignment" || kind === "sub-assignment") && !assignmentId) assignmentId = cm![2];
    const { title, code } = stripCourseSuffix(String(ev.summary ?? "").trim());
    if (!title) continue;
    const isAssignment = kind === "assignment" || kind === "sub-assignment" || kind === "assignment-override";
    // Calendar events that merely mention an exam ("Final Exam Review Session", "Midterm tutoring hours")
    // are sessions, not deadlines — unless they say something is due.
    const supportOnly = EXAM_SUPPORT.test(title) && !/\b(due|deadline|submit|submission)\b/i.test(title);
    if (!isAssignment && !opts.includeAllEvents && (!ACADEMIC_EVENT.test(title) || supportOnly)) {
      skippedNonAcademic++;
      continue;
    }
    let type: TaskType = inferType(title);
    if (type === "other") type = isAssignment ? "assignment" : "other";
    const description = String(ev.description ?? "").replace(/\s+/g, " ").trim().slice(0, 1000) || null;
    const dtstamp = ev.component.getFirstPropertyValue("dtstamp") as ICAL.Time | null;
    const evidenceAt = dtstamp ? iso(timeToDateTime(dtstamp, "utc").dt) : null;
    const assignmentUrl = host && courseId && assignmentId ? `https://${host}/courses/${courseId}/assignments/${assignmentId}` : rawUrl || null;
    const crossKeys = host && assignmentId ? [`canvas:${host}:assignment:${assignmentId}`] : [];
    const course = code || courseId ? { code: code ?? undefined, canvasCourseId: courseId ?? undefined, aliases: code ? [code] : [] } : undefined;

    const build = (start: ICAL.Time, end: ICAL.Time | null, externalId: string): Candidate | null => {
      let s = timeToDateTime(start, opts.timezone);
      const e = end ? timeToDateTime(end, opts.timezone) : null;
      // Canvas "all-day" assignment ⇔ due 11:59 PM where the course is (see header comment).
      const canvasAllDayAssignment = isAssignment && !!cm && s.allDay;
      if (canvasAllDayAssignment) {
        const zone = opts.courseTimezone && DateTime.now().setZone(opts.courseTimezone).isValid ? opts.courseTimezone : opts.timezone;
        s = { dt: DateTime.fromObject({ year: start.year, month: start.month, day: start.day, hour: 23, minute: 59 }, { zone }), allDay: false };
      }
      const isExam = ["exam", "midterm", "final"].includes(type) || (!isAssignment && type === "quiz");
      const startsAt = s.allDay ? s.dt.startOf("day") : s.dt;
      const dueAt = isAssignment ? s.dt : isExam ? startsAt : e && !e.allDay ? e.dt : s.dt;
      return {
        sourceType,
        externalId,
        crossKeys,
        course,
        title,
        type,
        description,
        dueAt: iso(dueAt),
        startAt: !isAssignment ? iso(startsAt) : null,
        endAt: !isAssignment && e && !e.allDay ? iso(e.dt) : null,
        allDay: s.allDay,
        timezone: canvasAllDayAssignment ? s.dt.zoneName ?? opts.timezone : opts.timezone,
        dateStatus: "confirmed",
        url: assignmentUrl,
        evidence: `${String(ev.summary ?? "").trim()} — ${
          s.allDay
            ? s.dt.toFormat("ccc LLL d, yyyy") + " (all day)"
            : s.dt.toFormat("ccc LLL d, yyyy h:mm a ZZZZ") + (canvasAllDayAssignment ? " (Canvas sends 11:59 PM deadlines as date-only)" : "")
        }`,
        evidenceLocation: { uid, calendar: calName || undefined },
        evidenceAt,
        sourceUrl: assignmentUrl,
        sourceLabel: calName || (isCanvas ? "Canvas calendar" : "Calendar file"),
        confidence: cm ? 0.97 : 0.9,
        extractor: "structured",
      };
    };

    if (ev.isRecurring()) {
      const it = ev.iterator();
      let next: ICAL.Time | null;
      let n = 0;
      while ((next = it.next()) && n < 400) {
        n++;
        const det = ev.getOccurrenceDetails(next);
        const occStart = timeToDateTime(det.startDate, opts.timezone).dt;
        if (occStart > winEnd) break;
        if (occStart < winStart) continue;
        const c = build(det.startDate, det.endDate, `${uid}::${occStart.toUTC().toISO({ suppressMilliseconds: true })}`);
        if (c) {
          c.seriesKey = uid;
          if (det.item !== ev) c.title = stripCourseSuffix(String(det.item.summary ?? title)).title || title;
          candidates.push(c);
        }
      }
    } else {
      const c = build(ev.startDate, ev.endDate ?? null, uid);
      if (c) candidates.push(c);
    }
  }
  if (skippedNonAcademic) warnings.push(`${skippedNonAcademic} calendar event(s) skipped because they don't look like deadlines or exams (enable "include all events" to keep them).`);
  return {
    candidates,
    snapshotIds: candidates.map((c) => c.externalId),
    snapshotWindow: isCanvas ? { start: winStart.toJSDate(), end: winEnd.toJSDate() } : undefined,
    warnings,
    meta: { calendarName: calName, isCanvas, events: vevents.length },
  };
}

export function normalizeFeedUrl(raw: string): string {
  const t = raw.trim().replace(/^webcal:\/\//i, "https://");
  const u = new URL(t);
  if (u.protocol === "http:" && process.env.NODE_ENV !== "test") u.protocol = "https:";
  return u.toString();
}

export async function fetchIcsFeed(url: string, opts: { allowPrivateForTests?: boolean } = {}): Promise<string> {
  try {
    const res = await safeFetch(normalizeFeedUrl(url), {
      timeoutMs: 15_000,
      maxBytes: 8 * 1024 * 1024,
      allowedContentTypes: /^(text\/calendar|text\/plain|application\/(octet-stream|ics|calendar))$/,
      headers: { accept: "text/calendar, text/plain;q=0.5" },
      allowPrivateForTests: opts.allowPrivateForTests,
    });
    const body = res.text();
    if (!/BEGIN:VCALENDAR/i.test(body.slice(0, 2048))) throw new FetchError("The URL did not return a calendar feed.");
    return body;
  } catch (e) {
    if (e instanceof FetchError && (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 400)) {
      throw new FeedAuthError(`Canvas rejected the feed URL (HTTP ${e.status}). It may have been reset — copy a fresh Calendar Feed URL.`);
    }
    throw e;
  }
}

export class FeedAuthError extends Error {
  constructor(m: string) {
    super(m);
    this.name = "FeedAuthError";
  }
}
