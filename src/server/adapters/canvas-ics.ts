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
 *
 * Any other entry is read by core/normalize.ts readCalendarEntry: a lecture or meeting keeps its stated
 * start and end and is never due (startAt = dueAt = its start, see lib/task-rules.ts isEvent). A
 * cancelled entry (STATUS:CANCELLED, or a METHOD:CANCEL file) is reported as a cancellation of what has
 * the same UID and is never added. A cancellation needs no title or time (RFC 5546 asks only for the
 * UID), so it is read before the filters, and one without a time says none.
 */
import ICAL from "ical.js";
import { DateTime } from "luxon";
import { EXAM_SUPPORT, inferType, readCalendarEntry, stripCourseSuffix } from "../core/normalize";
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
  const allCancelled = /^cancel$/i.test(String(root.getFirstPropertyValue("method") ?? ""));
  const isCancelled = (ev: ICAL.Event) => allCancelled || /^cancelled$/i.test(String(ev.component.getFirstPropertyValue("status") ?? ""));
  const calName = String(root.getFirstPropertyValue("x-wr-calname") ?? "");
  const vevents = root.getAllSubcomponents("vevent");
  const hasStart = (ev: ICAL.Event) => ev.component.hasProperty("dtstart");
  // Group recurrence exceptions with their master.
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const v of vevents) {
    // Without a list, ical.js relates every exception in the file to every event, whatever its UID.
    const ev = new ICAL.Event(v, { exceptions: [] });
    if (!ev.uid) continue;
    if (v.hasProperty("recurrence-id")) exceptions.push(ev);
    else masters.set(ev.uid, ev);
  }
  // Entries still listed that couldn't be read, and series cancelled as a whole: nothing of theirs is missing.
  const listedUids = new Set<string>();
  let unreadable = 0;
  /** One entry that can't be read doesn't stop the others. */
  const each = (list: Iterable<ICAL.Event>, read: (ev: ICAL.Event) => void) => {
    for (const ev of list) {
      try {
        read(ev);
      } catch {
        unreadable++;
        listedUids.add(ev.uid);
      }
    }
  };

  const windowBack = opts.windowDays?.back ?? 30;
  const windowAhead = opts.windowDays?.ahead ?? 366;
  const winStart = now.minus({ days: windowBack });
  const winEnd = now.plus({ days: windowAhead });
  const candidates: Candidate[] = [];
  let isCanvas = /canvas/i.test(calName);
  let skippedNonAcademic = 0;

  /** What an entry says about itself, whichever of its times it is listed at. */
  const readEntry = (ev: ICAL.Event) => {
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
    const isAssignment = kind === "assignment" || kind === "sub-assignment" || kind === "assignment-override";
    const description = String(ev.description ?? "").replace(/\s+/g, " ").trim().slice(0, 1000) || null;
    const dtstamp = ev.component.getFirstPropertyValue("dtstamp") as ICAL.Time | null;
    const evidenceAt = dtstamp ? iso(timeToDateTime(dtstamp, "utc").dt) : null;
    const assignmentUrl = host && courseId && assignmentId ? `https://${host}/courses/${courseId}/assignments/${assignmentId}` : rawUrl || null;
    const crossKeys = host && assignmentId ? [`canvas:${host}:assignment:${assignmentId}`] : [];
    const course = code || courseId ? { code: code ?? undefined, canvasCourseId: courseId ?? undefined, aliases: code ? [code] : [] } : undefined;

    const build = (start: ICAL.Time, end: ICAL.Time | null, externalId: string, item: ICAL.Event = ev, occurrence?: string): Candidate => {
      // A changed meeting of a series can carry its own name.
      const name = item === ev ? title : stripCourseSuffix(String(item.summary ?? title)).title || title;
      let s = timeToDateTime(start, opts.timezone);
      let e = end ? timeToDateTime(end, opts.timezone) : null;
      // An all-day entry ends the day before its DTEND.
      if (e?.allDay) e = { dt: e.dt.minus({ days: 1 }), allDay: true };
      if (e && e.dt <= s.dt) e = null;
      // Canvas "all-day" assignment ⇔ due 11:59 PM where the course is (see header comment).
      const canvasAllDayAssignment = isAssignment && !!cm && s.allDay;
      if (canvasAllDayAssignment) {
        const zone = opts.courseTimezone && DateTime.now().setZone(opts.courseTimezone).isValid ? opts.courseTimezone : opts.timezone;
        s = { dt: DateTime.fromObject({ year: start.year, month: start.month, day: start.day, hour: 23, minute: 59 }, { zone }), allDay: false };
      }
      const read = isAssignment ? { type: inferType(name), deadline: true } : readCalendarEntry(name, !!e);
      const type: TaskType = isAssignment && read.type === "other" ? "assignment" : read.type;
      const isExam = !read.deadline && ["exam", "midterm", "final", "quiz"].includes(type);
      const startsAt = s.allDay && isExam ? s.dt.startOf("day") : s.dt;
      const dueAt = !read.deadline ? startsAt : !isAssignment && e && !e.allDay ? e.dt : s.dt;
      const endAt = read.deadline || (isExam && e?.allDay) ? null : iso(e?.dt);
      const day = (x: DateTime) => x.toFormat("ccc LLL d, yyyy");
      const clock = (x: DateTime) => x.toFormat("h:mm a ZZZZ");
      const until = !endAt || !e ? "" : e.allDay ? ` – ${day(e.dt)}` : ` – ${e.dt.hasSame(s.dt, "day") ? "" : `${day(e.dt)} `}${clock(e.dt)}`;
      return {
        sourceType,
        externalId,
        crossKeys,
        course,
        title: name,
        type,
        description,
        dueAt: iso(dueAt),
        startAt: read.deadline ? null : iso(startsAt),
        endAt,
        allDay: s.allDay,
        timezone: canvasAllDayAssignment ? s.dt.zoneName ?? opts.timezone : opts.timezone,
        dateStatus: "confirmed",
        url: assignmentUrl,
        evidence: `${String(item.summary ?? ev.summary ?? "").trim()} — ${
          s.allDay
            ? `${day(s.dt)}${until} (all day)`
            : `${day(s.dt)} ${clock(s.dt)}${until}${canvasAllDayAssignment ? " (Canvas sends 11:59 PM deadlines as date-only)" : ""}`
        }`,
        // The entry's identity, and what it said last time: the end isn't observed anywhere else.
        evidenceLocation: { uid, occurrence, calendar: calName || undefined, endAt, cancelled: false },
        evidenceAt,
        sourceUrl: assignmentUrl,
        sourceLabel: calName || (isCanvas ? "Canvas calendar" : "Calendar file"),
        confidence: cm ? 0.97 : 0.9,
        extractor: "structured",
      };
    };

    /** Known by its UID (and meeting) alone. The title is only for display: nothing is matched by it. */
    const cancellation = (externalId: string, scope: { occurrence?: string; following?: boolean }): Candidate => {
      const summary = String(ev.summary ?? "").trim();
      const at = hasStart(ev) ? timeToDateTime(ev.startDate, opts.timezone) : null;
      const when = at?.dt.isValid ? at.dt.toFormat(at.allDay ? "ccc LLL d, yyyy" : "ccc LLL d, yyyy h:mm a ZZZZ") : "";
      return {
        sourceType,
        externalId,
        crossKeys,
        course,
        title: title || "Cancelled event",
        type: "other",
        dueAt: null,
        startAt: null,
        endAt: null,
        timezone: opts.timezone,
        dateStatus: "tbd",
        url: assignmentUrl,
        intent: "cancellation",
        evidence: `Cancelled${summary || when ? ": " : ""}${[summary, when].filter(Boolean).join(" — ")}`,
        evidenceLocation: { uid, ...scope, calendar: calName || undefined, cancelled: true },
        evidenceAt,
        sourceUrl: assignmentUrl,
        sourceLabel: calName || (isCanvas ? "Canvas calendar" : "Calendar file"),
        confidence: cm ? 0.97 : 0.9,
        extractor: "structured",
      };
    };
    return { uid, title, isAssignment, build, cancellation };
  };
  const occurrenceId = (t: ICAL.Time) => {
    const at = timeToDateTime(t, opts.timezone).dt.toUTC().toISO({ suppressMilliseconds: true });
    if (!at) throw new Error("not a time");
    return at;
  };

  // ── Cancelled entries: a whole event or series, then single meetings of a series that stays ──
  const isGone = (uid: string) => masters.has(uid) && isCancelled(masters.get(uid)!);
  const gone: Array<{ uid: string; at: string; following: boolean; c: Candidate }> = [];
  each([...masters.values()].filter(isCancelled), (ev) => {
    candidates.push(readEntry(ev).cancellation(ev.uid, {}));
    listedUids.add(ev.uid);
  });
  each(exceptions.filter((ex) => isCancelled(ex) && !isGone(ex.uid)), (ex) => {
    const at = occurrenceId(ex.recurrenceId);
    const following = ex.modifiesFuture();
    const c = readEntry(ex).cancellation(`${ex.uid}::${at}`, { occurrence: at, ...(following ? { following } : {}) });
    gone.push({ uid: ex.uid, at, following, c });
    candidates.push(c);
  });
  each(exceptions.filter((ex) => !isGone(ex.uid)), (ex) => {
    if (hasStart(ex)) masters.get(ex.uid)?.relateException(ex);
    else if (!isCancelled(ex)) throw new Error("no start");
  });

  // ── Everything else ──
  const alsoListed: string[] = [];
  each([...masters.values()].filter((ev) => !isCancelled(ev)), (ev) => {
    const { uid, title, isAssignment, build } = readEntry(ev);
    if (!title) return;
    // Calendar events that merely mention an exam ("Final Exam Review Session", "Midterm tutoring hours")
    // are sessions, not deadlines — unless they say something is due.
    const supportOnly = EXAM_SUPPORT.test(title) && !/\b(due|deadline|submit|submission)\b/i.test(title);
    if (!isAssignment && !opts.includeAllEvents && (!ACADEMIC_EVENT.test(title) || supportOnly)) {
      skippedNonAcademic++;
      return;
    }
    if (!hasStart(ev)) throw new Error("no start");
    if (!ev.isRecurring()) {
      candidates.push(build(ev.startDate, ev.endDate ?? null, uid));
      return;
    }
    const series: Array<{ c: Candidate; movedId: string }> = [];
    const cancelled: typeof series = [];
    const it = ev.iterator();
    let next: ICAL.Time | null;
    let n = 0;
    while ((next = it.next()) && n < 400) {
      n++;
      const det = ev.getOccurrenceDetails(next);
      const occStart = timeToDateTime(det.startDate, opts.timezone).dt;
      if (occStart > winEnd) break;
      if (occStart < winStart) continue;
      // A meeting is known by when the series put it, so moving it keeps the same task.
      const at = occurrenceId(next);
      const movedId = `${uid}::${occurrenceId(det.startDate)}`;
      const off = gone.find((g) => g.uid === uid && (g.at === at || (g.following && g.at < at)));
      if (off) {
        if (off.at === at) cancelled.push({ c: off.c, movedId });
        else alsoListed.push(`${uid}::${at}`);
        continue;
      }
      const c = build(det.startDate, det.endDate, `${uid}::${at}`, det.item, at);
      c.seriesKey = uid;
      series.push({ c, movedId });
    }
    // Moved meetings used to be stored under their new time.
    const ids = new Set([...series, ...cancelled].map((x) => x.c.externalId));
    for (const { c, movedId } of [...series, ...cancelled]) if (!ids.has(movedId)) c.previousExternalIds = [movedId];
    candidates.push(...series.map((x) => x.c));
  });
  if (skippedNonAcademic) warnings.push(`${skippedNonAcademic} calendar event(s) skipped because they don't look like deadlines or exams (enable "include all events" to keep them).`);
  if (unreadable) warnings.push(`${unreadable} calendar event(s) skipped because they couldn't be read.`);
  return {
    candidates,
    snapshotIds: [...candidates.map((c) => c.externalId), ...alsoListed],
    snapshotUids: [...listedUids],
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
