/**
 * Database schema (PostgreSQL via Drizzle ORM).
 *
 * Every user-owned table carries `user_id` and every query in the service layer filters on it —
 * that column is the data-isolation boundary between users (and between demo sandboxes).
 */
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  real,
  jsonb,
  date,
  uniqueIndex,
  index,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

// ───────────────────────────────── Users & auth ─────────────────────────────────

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name"),
    passwordHash: text("password_hash"),
    /** When the student proved they receive mail at `email` (a verification link, a reset link, or a provider that vouches for it). */
    emailVerifiedAt: ts("email_verified_at"),
    timezone: text("timezone").notNull().default("America/Los_Angeles"),
    isDemo: boolean("is_demo").notNull().default(false),
    demoExpiresAt: ts("demo_expires_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(sql`lower(${t.email})`)],
);

export const signupCodes = pgTable("signup_codes", {
  emailKey: text("email_key").primaryKey(),
  digest: text("digest").notNull(),
  expiresAt: ts("expires_at").notNull(),
});

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the session token; the raw token only lives in the user's cookie. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export type ReminderChannelPrefs = { inApp: boolean; email: boolean; push: boolean };

export const userSettings = pgTable("user_settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Minutes before the deadline at which to remind, e.g. [10080, 4320, 1440, 720, 60]. */
  reminderOffsets: jsonb("reminder_offsets").$type<number[]>().notNull().default([10080, 4320, 1440, 720, 60]),
  channels: jsonb("channels").$type<ReminderChannelPrefs>().notNull().default({ inApp: true, email: false, push: false }),
  notificationEmail: text("notification_email"),
  digestEnabled: boolean("digest_enabled").notNull().default(true),
  /** Local hour (0-23, in the user's timezone) for the daily digest. */
  digestHour: integer("digest_hour").notNull().default(8),
  overdueAlerts: boolean("overdue_alerts").notNull().default(true),
  changeAlerts: boolean("change_alerts").notNull().default(true),
  newTaskAlerts: boolean("new_task_alerts").notNull().default(true),
  /** Auto-sync interval for connected integrations; 0 disables background sync. */
  syncIntervalMinutes: integer("sync_interval_minutes").notNull().default(60),
  /** Items extracted with confidence >= this go straight in; lower ones wait in Import Review. */
  autoImportThreshold: real("auto_import_threshold").notNull().default(0.8),
  /** Opt-in: allow configured AI provider to process syllabus / web text. */
  aiDecisionAt: ts("ai_decision_at"),
  allowAiProcessing: boolean("allow_ai_processing").notNull().default(false),
  /**
   * The AI notice the latest decision answered. Permission given under an earlier notice doesn't count:
   * nothing goes to the AI service until the student answers the current one (AI_NOTICE).
   */
  aiNotice: text("ai_notice"),
  /** Separate opt-in required by Google's Limited Use policy for Gmail-derived content. */
  allowAiForGmail: boolean("allow_ai_for_gmail").notNull().default(false),
  currentTermId: uuid("current_term_id"),
  /** Free text, e.g. "UC San Diego" (used for guides and term presets). */
  school: text("school"),
  /** IPEDS UNITID when the school was picked from the U.S. list (gives its calendar system). */
  schoolId: integer("school_id"),
  /** The student's Canvas host, e.g. "canvas.ucsd.edu", for links straight to its Calendar page. */
  canvasDomain: text("canvas_domain"),
  /** Set when the user finishes (or skips) onboarding. */
  onboardedAt: ts("onboarded_at"),
  /** When the first-run tour ended or was skipped. One each: the web and the iOS app are laid out differently. */
  tourWebSeenAt: ts("tour_web_seen_at"),
  tourIosSeenAt: ts("tour_ios_seen_at"),
  /** Secret token for the personal ICS subscription URL (null = disabled). */
  calendarToken: text("calendar_token"),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("user_settings_calendar_token_idx").on(t.calendarToken)]);

// ───────────────────────────────── Academic structure ─────────────────────────────────

export const terms = pgTable(
  "terms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    /** Monday of instructional week 1 (enables "Week 5" resolution). */
    week1Start: date("week1_start", { mode: "string" }),
    finalsStart: date("finals_start", { mode: "string" }),
    finalsEnd: date("finals_end", { mode: "string" }),
    timezone: text("timezone").notNull().default("America/Los_Angeles"),
    /** Days without instruction (from the school's calendar), so a recurring date on one is flagged. */
    holidays: jsonb("holidays").$type<Array<{ date: string; name: string }> | null>(),
    createdAt: createdAt(),
  },
  (t) => [index("terms_user_idx").on(t.userId)],
);

export const courses = pgTable(
  "courses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    termId: uuid("term_id").references(() => terms.id, { onDelete: "set null" }),
    /** Normalised course code, e.g. "DSC 190". */
    code: text("code").notNull(),
    name: text("name"),
    color: text("color").notNull().default("#3D6E9E"),
    /** Other identifiers seen for this course: "DSC190_FA26_A00", Canvas names, etc. */
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    canvasCourseId: text("canvas_course_id"),
    gradescopeCourseId: text("gradescope_course_id"),
    muted: boolean("muted").notNull().default(false),
    /** Archived course (e.g. a past term): hidden from Today/Upcoming/Calendar, no reminders. */
    hidden: boolean("hidden").notNull().default(false),
    /** Per-course reminder offsets in minutes; null = use the user's defaults, [] = no reminders. */
    reminderOffsets: jsonb("reminder_offsets").$type<number[] | null>(),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("courses_user_idx").on(t.userId), index("courses_user_code_idx").on(t.userId, t.code)],
);

/**
 * One merge of duplicate courses into a surviving course, with the rows as they were before it, so
 * a merge can be audited and undone by hand.
 */
export const courseMerges = pgTable(
  "course_merges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Not a foreign key: the record outlives a later deletion of the course. */
    survivorId: uuid("survivor_id").notNull(),
    survivorBefore: jsonb("survivor_before").$type<Record<string, unknown>>().notNull(),
    /** The merged course rows, as they were before they were removed. */
    merged: jsonb("merged").$type<Record<string, unknown>[]>().notNull(),
    movedTasks: jsonb("moved_tasks").$type<Array<{ taskId: string; fromCourseId: string }>>().notNull(),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("course_merges_user_idx").on(t.userId)],
);

// ─────────────────────────── Shared course intelligence ───────────────────────────
//
// Public course materials are fetched and understood once and reused by every student who follows
// them. Nothing here is user data: private sources (a personal sheet, an upload, an email) never get
// a public source, and their extraction runs carry the owner's user_id and are deleted with them.
// A user's tasks stay in `tasks`; these tables only feed them.

/**
 * One course as taught in one term (and section, when the source names one). The key includes the
 * term, so Fall 2026 and Winter 2027 of the same course are never the same offering.
 */
export const courseOfferings = pgTable(
  "course_offerings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** institution|term|course|section, normalised. */
    offeringKey: text("offering_key").notNull(),
    institution: text("institution"),
    termName: text("term_name").notNull(),
    courseCode: text("course_code").notNull(),
    courseName: text("course_name"),
    section: text("section"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("course_offerings_key_idx").on(t.offeringKey)],
);

/** A public course page or repository, fetched once for everyone who follows it. */
export const publicSources = pgTable(
  "public_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Normalised URL (no fragment, no tracking parameters). Never holds credentials. */
    canonicalUrl: text("canonical_url").notNull(),
    kind: text("kind").notNull(),
    offeringId: uuid("offering_id").references(() => courseOfferings.id, { onDelete: "set null" }),
    /** Not a foreign key (the version row references this one). */
    currentVersionId: uuid("current_version_id"),
    lastFetchedAt: ts("last_fetched_at"),
    lastError: text("last_error"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** Lease that lets one sync fetch the source while the others reuse what it stores. */
    fetchLeaseUntil: ts("fetch_lease_until"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("public_sources_url_idx").on(t.canonicalUrl)],
);

/** One distinct content of a public source. A fetch that finds the same content adds no row. */
export const sourceVersions = pgTable(
  "source_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => publicSources.id, { onDelete: "cascade" }),
    contentHash: text("content_hash").notNull(),
    /** The fetched documents, structure preserved (blocks, tables), as the extractors read them. */
    documents: jsonb("documents").$type<unknown[]>().notNull(),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    repoName: text("repo_name"),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("source_versions_hash_idx").on(t.sourceId, t.contentHash), index("source_versions_source_idx").on(t.sourceId, t.fetchedAt)],
);

/**
 * One extraction of one source version under one context and one set of versions. It is both the
 * cache (cache_key is unique, and a succeeded run is reused) and the job (status, attempts, lease).
 * A failed run is never served from the cache: it is retried or replaced.
 */
export const extractionRuns = pgTable(
  "extraction_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Hash of the content, context, extractor, contract/instructions/processing/rules versions, provider and model. */
    cacheKey: text("cache_key").notNull(),
    requestedByIntegrationId: uuid("requested_by_integration_id").references(() => integrations.id, { onDelete: "set null" }),
    /** public: shared by every subscriber of the source. private: one user's source; user_id is set. */
    scope: text("scope").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id").references(() => publicSources.id, { onDelete: "cascade" }),
    sourceVersionId: uuid("source_version_id").references(() => sourceVersions.id, { onDelete: "cascade" }),
    contentHash: text("content_hash").notNull(),
    /** rules | semantic */
    extractor: text("extractor").notNull(),
    contractVersion: text("contract_version"),
    instructionsVersion: text("instructions_version"),
    processingVersion: text("processing_version").notNull(),
    rulesVersion: text("rules_version").notNull(),
    provider: text("provider"),
    model: text("model"),
    /** Time zone and term the run used: the same page read for another term is another run. */
    context: jsonb("context").$type<Record<string, unknown>>().notNull(),
    /** pending | running | succeeded | failed | skipped */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    leaseUntil: ts("lease_until"),
    nextAttemptAt: ts("next_attempt_at"),
    errorKind: text("error_kind"),
    error: text("error"),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    /** Provider-reported usage only; never estimated. */
    usage: jsonb("usage").$type<Record<string, unknown> | null>(),
    timings: jsonb("timings").$type<Record<string, unknown> | null>(),
    createdAt: createdAt(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    uniqueIndex("extraction_runs_cache_key_idx").on(t.cacheKey),
    index("extraction_runs_queue_idx").on(t.status, t.nextAttemptAt),
    index("extraction_runs_source_idx").on(t.sourceId, t.createdAt),
    index("extraction_runs_user_idx").on(t.userId),
  ],
);

/**
 * The obligations one run found, one row per dated item (a recurring rule's occurrences each get a
 * row; `rule` keeps the rule). Comparing two runs' rows is how changes to a source are detected.
 */
export const sourceObligations = pgTable(
  "source_obligations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => extractionRuns.id, { onDelete: "cascade" }),
    /** The stable external id the item has in every subscriber's tasks. */
    key: text("key").notNull(),
    title: text("title").notNull(),
    type: text("type").notNull(),
    requirement: text("requirement").notNull().default("required"),
    dueAt: ts("due_at"),
    startAt: ts("start_at"),
    endAt: ts("end_at"),
    dateStatus: text("date_status").notNull(),
    seriesKey: text("series_key"),
    rule: jsonb("rule").$type<Record<string, unknown> | null>(),
    /** Hash of the fields a student would notice changing. */
    signature: text("signature").notNull(),
    candidate: jsonb("candidate").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [uniqueIndex("source_obligations_run_key_idx").on(t.runId, t.key)],
);

// ───────────────────────────────── Tasks ─────────────────────────────────

/**
 * dateStatus:
 *   confirmed  – a concrete due date/time from a reliable source
 *   time_assumed – date known, time not stated (stored as 23:59 local, flagged)
 *   derived    – computed from week numbers / relative expressions with term context
 *   week_only  – only a window is known (e.g. "Week 5", "Finals week"); dueAt is null
 *   tbd        – no date known (e.g. "TBD"); dueAt is null
 */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    courseId: uuid("course_id").references(() => courses.id, { onDelete: "set null" }),
    termId: uuid("term_id").references(() => terms.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Lower-cased, canonicalised title used for matching. */
    normalizedTitle: text("normalized_title").notNull(),
    /** e.g. "8" for "Assignment 08". */
    taskNumber: text("task_number"),
    type: text("type").notNull().default("assignment"),
    /** required | optional | conditional, as the source says. */
    requirement: text("requirement").notNull().default("required"),
    description: text("description"),
    releaseAt: ts("release_at"),
    startAt: ts("start_at"),
    dueAt: ts("due_at"),
    endAt: ts("end_at"),
    lateDueAt: ts("late_due_at"),
    allDay: boolean("all_day").notNull().default(false),
    /** The late deadline's source gave a date but no time; lateDueAt is the end of that day. */
    lateAllDay: boolean("late_all_day").notNull().default(false),
    timezone: text("timezone").notNull().default("America/Los_Angeles"),
    dateStatus: text("date_status").notNull().default("confirmed"),
    /** Human text for dates that could not be resolved ("Week 5", "TBD"). */
    dateText: text("date_text"),
    /** open | done */
    status: text("status").notNull().default("open"),
    completedAt: ts("completed_at"),
    /** unknown | not_submitted | submitted | graded | late | missing | excused */
    submissionStatus: text("submission_status").notNull().default("unknown"),
    /** active | cancelled | removed_at_source */
    lifecycle: text("lifecycle").notNull().default("active"),
    url: text("url"),
    confidence: real("confidence").notNull().default(1),
    needsReview: boolean("needs_review").notNull().default(false),
    /** Which source currently "owns" the due date (for conflict resolution). */
    dueSourceId: uuid("due_source_id"),
    /** True once the user edited the due date by hand: automatic updates then become conflicts. */
    dueLockedByUser: boolean("due_locked_by_user").notNull().default(false),
    seriesKey: text("series_key"),
    /** Per-task reminder offsets in minutes; null = inherit from course/user, [] = no reminders. */
    reminderOffsets: jsonb("reminder_offsets").$type<number[] | null>(),
    isDemo: boolean("is_demo").notNull().default(false),
    /** Soft delete: keeps a tombstone so re-syncs don't resurrect a task the user deleted. */
    deletedAt: ts("deleted_at"),
    lastSyncedAt: ts("last_synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tasks_user_due_idx").on(t.userId, t.dueAt),
    index("tasks_user_course_idx").on(t.userId, t.courseId),
  ],
);

/** One row per (source, external item). A task can have many sources. */
export const taskSources = pgTable(
  "task_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id"),
    importBatchId: uuid("import_batch_id"),
    /** canvas_ics | canvas_api | gradescope_import | gradescope_email | gmail | email_file | email_text |
     *  syllabus_pdf | syllabus_text | schedule_table | class_post | web | github | manual | demo */
    sourceType: text("source_type").notNull(),
    /** Stable id within the source (ICS UID, Canvas id, Gmail message id + index, URL#key…). */
    externalId: text("external_id").notNull(),
    /** Cross-source identity keys, e.g. ["canvas:assignment:123", "gradescope:assignment:77"]. */
    crossKeys: jsonb("cross_keys").$type<string[]>().notNull().default([]),
    sourceUrl: text("source_url"),
    sourceLabel: text("source_label"),
    evidence: text("evidence"),
    /** e.g. { page: 3 } or { messageId, subject } */
    evidenceLocation: jsonb("evidence_location").$type<Record<string, unknown>>(),
    /** When the source made this statement (email Date header, ICS DTSTAMP, fetch time). */
    evidenceAt: ts("evidence_at"),
    observedTitle: text("observed_title"),
    observedDueAt: ts("observed_due_at"),
    /** The source gave its due date with no time. Null: no due date observed. */
    observedAllDay: boolean("observed_all_day"),
    observedLateDueAt: ts("observed_late_due_at"),
    /** The source gave its late deadline as a date with no time. Null: no late deadline observed. */
    observedLateAllDay: boolean("observed_late_all_day"),
    observedReleaseAt: ts("observed_release_at"),
    observedDateStatus: text("observed_date_status"),
    confidence: real("confidence").notNull().default(1),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    removedAt: ts("removed_at"),
  },
  (t) => [
    uniqueIndex("task_sources_identity").on(t.userId, t.sourceType, t.externalId),
    index("task_sources_task_idx").on(t.taskId),
    index("task_sources_integration_idx").on(t.integrationId),
  ],
);

/** Append-only history of changes to a task (deadline changes, cancellations, edits). */
export const taskChanges = pgTable(
  "task_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    /** For a deadline field: the old or new value is a date with no time. */
    oldAllDay: boolean("old_all_day"),
    newAllDay: boolean("new_all_day"),
    /** auto | user | conflict_resolved | reread (the same words read in another zone: not shown as a move) */
    kind: text("kind").notNull().default("auto"),
    sourceType: text("source_type"),
    sourceId: uuid("source_id"),
    evidence: text("evidence"),
    changedAt: ts("changed_at").notNull().defaultNow(),
  },
  (t) => [index("task_changes_task_idx").on(t.taskId), index("task_changes_user_time_idx").on(t.userId, t.changedAt)],
);

/** Disagreements between sources that could not be resolved automatically. */
export const taskConflicts = pgTable(
  "task_conflicts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    currentValue: text("current_value"),
    proposedValue: text("proposed_value"),
    /** For a deadline: the current or proposed value is a date with no time. */
    currentAllDay: boolean("current_all_day"),
    proposedAllDay: boolean("proposed_all_day"),
    sourceId: uuid("source_id"),
    sourceType: text("source_type"),
    evidence: text("evidence"),
    reason: text("reason").notNull(),
    /** pending | accepted | rejected */
    status: text("status").notNull().default("pending"),
    createdAt: createdAt(),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("task_conflicts_user_status_idx").on(t.userId, t.status)],
);

// ───────────────────────────────── Integrations & sync ─────────────────────────────────

/**
 * kind: canvas_ics | canvas_api | gmail | gradescope | web
 * status: not_connected | connected | syncing | error | authorization_required | configuration_required
 */
export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    status: text("status").notNull().default("not_connected"),
    /** Non-secret configuration (base URL, filters, masked URL for display). */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** AES-256-GCM encrypted secret payload (ICS URL, API token, OAuth tokens). Never sent to clients. */
    secretEnc: text("secret_enc"),
    /** Incremental-sync cursor (e.g. Gmail last sync epoch, web content hashes). */
    cursor: jsonb("cursor").$type<Record<string, unknown>>().notNull().default({}),
    autoSync: boolean("auto_sync").notNull().default(true),
    lastSyncedAt: ts("last_synced_at"),
    lastSyncStatus: text("last_sync_status"),
    lastError: text("last_error"),
    nextSyncAt: ts("next_sync_at"),
    /** Lease used to prevent concurrent syncs of the same integration. */
    lockedUntil: ts("locked_until"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** The shared public source this website subscription reads, when the source is public. */
    publicSourceId: uuid("public_source_id").references(() => publicSources.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("integrations_user_idx").on(t.userId), index("integrations_next_sync_idx").on(t.nextSyncAt), index("integrations_public_source_idx").on(t.publicSourceId)],
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    trigger: text("trigger").notNull().default("manual"),
    status: text("status").notNull().default("running"),
    stats: jsonb("stats").$type<Record<string, number>>().notNull().default({}),
    error: text("error"),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("sync_runs_integration_idx").on(t.integrationId, t.startedAt)],
);

/** Minimal record of Gmail messages already processed (no bodies stored). */
export const processedMessages = pgTable(
  "processed_messages",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    threadId: text("thread_id"),
    rfcMessageId: text("rfc_message_id"),
    subject: text("subject"),
    sender: text("sender"),
    sentAt: ts("sent_at"),
    classification: text("classification"),
    itemsFound: integer("items_found").notNull().default(0),
    processedAt: ts("processed_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.integrationId, t.messageId] })],
);

// ───────────────────────────────── Imports & review ─────────────────────────────────

export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    integrationId: uuid("integration_id"),
    label: text("label").notNull(),
    fileName: text("file_name"),
    /** SHA-256 of the uploaded bytes / text — detects re-imports of the same file. */
    contentHash: text("content_hash"),
    /** pending_review | committed | discarded */
    status: text("status").notNull().default("pending_review"),
    referenceDate: ts("reference_date"),
    termId: uuid("term_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    committedAt: ts("committed_at"),
  },
  (t) => [index("import_batches_user_idx").on(t.userId, t.status)],
);

export const importItems = pgTable(
  "import_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    /** Serialised Candidate (see src/server/core/types.ts). */
    candidate: jsonb("candidate").$type<Record<string, unknown>>().notNull(),
    /** pending | accepted | rejected */
    decision: text("decision").notNull().default("pending"),
    /** Engine preview: create | update | duplicate | conflict */
    previewAction: text("preview_action"),
    previewTaskId: uuid("preview_task_id"),
    previewNote: text("preview_note"),
    resultTaskId: uuid("result_task_id"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("import_items_batch_idx").on(t.batchId)],
);

// ───────────────────────────────── Notifications ─────────────────────────────────

/** kind: reminder | digest | overdue | change | new_task | conflict | sync_error | test */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url"),
    /** Unique per user: guarantees the same reminder is never created twice. */
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: createdAt(),
    readAt: ts("read_at"),
  },
  (t) => [
    uniqueIndex("notifications_dedupe").on(t.userId, t.dedupeKey),
    index("notifications_user_time_idx").on(t.userId, t.createdAt),
  ],
);

/** channel: in_app | email | push ; status: pending | sent | failed | skipped */
export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lastAttemptAt: ts("last_attempt_at"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deliveries_unique").on(t.notificationId, t.channel),
    index("deliveries_status_idx").on(t.status),
  ],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("push_endpoint_unique").on(t.endpoint)],
);

/** Short-lived OAuth state (CSRF + PKCE verifier) for Gmail / Canvas OAuth flows. */
export const oauthStates = pgTable("oauth_states", {
  state: text("state").primaryKey(),
  /** The signed-in student the flow belongs to; empty for sign-in flows that start signed out. */
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  codeVerifier: text("code_verifier"),
  integrationId: uuid("integration_id"),
  /** Flow details: nonce, client, mode, and for app hand-offs the verified identity. Never tokens. */
  data: jsonb("data").$type<Record<string, unknown>>(),
  expiresAt: ts("expires_at").notNull(),
});

/**
 * Google and Apple sign-in identities. `subject` is the provider's stable account id; the email is
 * only what the provider reported and never decides which account an identity belongs to.
 */
export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    email: text("email"),
    emailVerified: boolean("email_verified").notNull().default(false),
    isPrivateEmail: boolean("is_private_email").notNull().default(false),
    /** Encrypted provider token kept only to revoke the grant on unlink or deletion (Apple). */
    secretEnc: text("secret_enc"),
    createdAt: createdAt(),
    lastUsedAt: ts("last_used_at"),
  },
  (t) => [uniqueIndex("user_identities_provider_subject").on(t.provider, t.subject), uniqueIndex("user_identities_user_provider").on(t.userId, t.provider)],
);

/** Email verification links (only the SHA-256 is stored; single use; expire after a day). */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The address the link was sent to; the link only verifies that address. */
    email: text("email").notNull(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: createdAt(),
  },
  (t) => [index("email_verifications_user_idx").on(t.userId)],
);

/** Password reset tokens (only the SHA-256 is stored; single use; short-lived). */
export const passwordResets = pgTable(
  "password_resets",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: createdAt(),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/** Fixed-window rate limiting buckets (login attempts, URL fetches, uploads). */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: ts("window_start").notNull().defaultNow(),
});

// ───────────────────────────────── Staff ─────────────────────────────────

/**
 * Platform roles. Granted only from the server's command line (`npm run chat:admin`), never through
 * the API, so no request can make its own sender an administrator.
 */
export const staffRoles = pgTable(
  "staff_roles",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** platform_admin */
    role: text("role").notNull(),
    /** "cli", or the id of the administrator who granted it. */
    grantedBy: text("granted_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.role] })],
);

// ───────────────────────────────── Class chat ─────────────────────────────────
//
// Verified course communities. Nothing here is derived from a student's private courses or sources:
// staff create a room for one course in one term at one school, and access comes only from an
// approved request (or, later, an institutional Canvas check the server enables explicitly).

export const chatInstitutions = pgTable(
  "chat_institutions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Lower-case domains whose verified addresses may request access, matched exactly, e.g. ["ucsd.edu"]. */
    emailDomains: jsonb("email_domains").$type<string[]>().notNull().default([]),
    /** IPEDS UNITID when known (the id in user_settings.school_id). */
    schoolId: integer("school_id"),
    /** e.g. "canvas.ucsd.edu". Read only by the enrollment check, which the server must enable. */
    canvasHost: text("canvas_host"),
    /** active | archived */
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("chat_institutions_name_idx").on(sql`lower(${t.name})`)],
);

/** One course in one term at one school. A null section denotes the whole course. */
export const chatRooms = pgTable(
  "chat_rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    institutionId: uuid("institution_id")
      .notNull()
      .references(() => chatInstitutions.id, { onDelete: "restrict" }),
    /** institution|year-season|COURSE CODE. Another term or another school is another room. */
    offeringKey: text("offering_key").notNull(),
    /** Normalised, e.g. "DSC 180A". */
    courseCode: text("course_code").notNull(),
    courseTitle: text("course_title"),
    /** fall | winter | spring | summer | summer1 | summer2 */
    termSeason: text("term_season").notNull(),
    termYear: integer("term_year").notNull(),
    /** As students know it, e.g. "Fall 2026". */
    termLabel: text("term_label").notNull(),
    section: text("section"),
    startsOn: date("starts_on", { mode: "string" }),
    /** Last day of the term, finals included. A week later the room becomes read-only. */
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    /** Canvas course ids of this offering (sections can be separate Canvas courses). */
    canvasCourseIds: jsonb("canvas_course_ids").$type<string[]>().notNull().default([]),
    /** open | closed (read-only) | archived (members lose access) */
    status: text("status").notNull().default("open"),
    /** Shown to students while their request waits: how enrollment is confirmed for this course. */
    verificationNote: text("verification_note"),
    pinnedNotice: text("pinned_notice"),
    pinnedAt: ts("pinned_at"),
    /** Bumped under the row lock for each message and each removal, so polls see changes in order. */
    lastEventSeq: integer("last_event_seq").notNull().default(0),
    lastMessageAt: ts("last_message_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("chat_rooms_offering_idx").on(t.offeringKey), index("chat_rooms_institution_idx").on(t.institutionId, t.status)],
);

export const chatMemberships = pgTable(
  "chat_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => chatRooms.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** member | moderator */
    role: text("role").notNull().default("member"),
    /** active | left | removed | banned */
    status: text("status").notNull().default("active"),
    /** The only name classmates see. Unique in the room, including former members. */
    displayName: text("display_name").notNull(),
    /** manual | canvas | staff */
    verifiedVia: text("verified_via").notNull(),
    verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: ts("verified_at").notNull(),
    /** Access lapses after this until enrollment is confirmed again. */
    verifiedUntil: ts("verified_until").notNull(),
    /** The school address the approval was for. A different address suspends access. */
    verifiedEmail: text("verified_email").notNull(),
    /** A moderator's temporary mute: the member can read but not post. */
    silencedUntil: ts("silenced_until"),
    /** The member's own setting: the room adds nothing to unread badges. */
    notificationsMuted: boolean("notifications_muted").notNull().default(false),
    lastReadSeq: integer("last_read_seq").notNull().default(0),
    joinedAt: ts("joined_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
    endedReason: text("ended_reason"),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("chat_memberships_room_user_idx").on(t.roomId, t.userId),
    uniqueIndex("chat_memberships_room_name_idx").on(t.roomId, sql`lower(${t.displayName})`),
    index("chat_memberships_user_idx").on(t.userId, t.status),
  ],
);

export const chatApplications = pgTable(
  "chat_applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => chatRooms.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Shown to the student and the reviewer, e.g. "DR-7K4Q-9M2X". */
    reference: text("reference").notNull(),
    /** join | reverify */
    kind: text("kind").notNull().default("join"),
    /** pending | approved | rejected | cancelled | expired */
    status: text("status").notNull().default("pending"),
    displayName: text("display_name").notNull(),
    section: text("section"),
    /** The verified school address when the request was made. */
    schoolEmail: text("school_email").notNull(),
    rulesVersion: text("rules_version").notNull(),
    rulesAcceptedAt: ts("rules_accepted_at").notNull(),
    /** What an automatic enrollment check found, for the reviewer. Never a token. */
    autoCheck: jsonb("auto_check").$type<Record<string, unknown> | null>(),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    /** enrollment_not_confirmed | wrong_course | wrong_term | display_name | other */
    rejectionReason: text("rejection_reason"),
    rejectionNote: text("rejection_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("chat_applications_reference_idx").on(t.reference),
    uniqueIndex("chat_applications_one_pending_idx").on(t.roomId, t.userId).where(sql`status = 'pending'`),
    index("chat_applications_status_idx").on(t.status, t.createdAt),
    index("chat_applications_user_idx").on(t.userId),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => chatRooms.id, { onDelete: "cascade" }),
    /** Null once the author's account is deleted: the row stays as a deleted message, so open chats drop it on their next update. */
    memberId: uuid("member_id").references(() => chatMemberships.id, { onDelete: "set null" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Order in the room, assigned under the room's row lock. */
    seq: integer("seq").notNull(),
    /** The room event that last changed this message (sent, deleted, removed, released). */
    changedSeq: integer("changed_seq").notNull(),
    /** Emptied when the message is deleted or removed. */
    body: text("body").notNull(),
    /** Hash of the normalised text, for repeat and cross-posting checks. Cleared with the body. */
    bodyHash: text("body_hash"),
    /** The sender's key for this message: a retried send returns the first one. */
    clientId: text("client_id").notNull(),
    replyToId: uuid("reply_to_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    /** visible | held (only its author and moderators see it) | deleted | removed */
    state: text("state").notNull().default("visible"),
    holdReason: text("hold_reason"),
    createdAt: createdAt(),
    changedAt: ts("changed_at"),
    changedBy: uuid("changed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("chat_messages_room_seq_idx").on(t.roomId, t.seq),
    index("chat_messages_room_changed_idx").on(t.roomId, t.changedSeq),
    uniqueIndex("chat_messages_author_client_idx").on(t.authorId, t.clientId),
    index("chat_messages_author_time_idx").on(t.authorId, t.createdAt),
  ],
);

export const chatReports = pgTable(
  "chat_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => chatRooms.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => chatMessages.id, { onDelete: "set null" }),
    reporterId: uuid("reporter_id").references(() => users.id, { onDelete: "set null" }),
    /** The reported member's account, kept for moderation if the message goes. */
    subjectUserId: uuid("subject_user_id").references(() => users.id, { onDelete: "set null" }),
    /** message | contact (a note to the moderators) */
    kind: text("kind").notNull().default("message"),
    /** cheating | harassment | spam | impersonation | private_info | other | contact */
    reason: text("reason").notNull(),
    note: text("note"),
    /** The message as reported: moderation evidence, wiped 180 days after the report is resolved. */
    messageSnapshot: text("message_snapshot"),
    subjectName: text("subject_name"),
    /** open | actioned | dismissed */
    status: text("status").notNull().default("open"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: ts("resolved_at"),
    resolutionNote: text("resolution_note"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("chat_reports_message_reporter_idx").on(t.messageId, t.reporterId),
    index("chat_reports_status_idx").on(t.status, t.createdAt),
    index("chat_reports_room_idx").on(t.roomId),
  ],
);

/** One student hiding another everywhere. The blocked student is not told. */
export const chatBlocks = pgTable(
  "chat_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    blockerId: uuid("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Who it is, as the blocker saw them: the display name and the room. */
    blockedName: text("blocked_name").notNull(),
    roomId: uuid("room_id").references(() => chatRooms.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("chat_blocks_pair_idx").on(t.blockerId, t.blockedId)],
);

/** Removal from every class chat. Keyed by a hash of the school address too, so deleting the account doesn't lift it. */
export const chatBans = pgTable(
  "chat_bans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    emailHash: text("email_hash").notNull(),
    reason: text("reason").notNull(),
    expiresAt: ts("expires_at"),
    liftedAt: ts("lifted_at"),
    liftedBy: uuid("lifted_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("chat_bans_user_idx").on(t.userId), index("chat_bans_email_idx").on(t.emailHash)],
);

/** What staff did, for review. */
export const chatModerationActions = pgTable(
  "chat_moderation_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    roomId: uuid("room_id").references(() => chatRooms.id, { onDelete: "set null" }),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
    applicationId: uuid("application_id"),
    messageId: uuid("message_id"),
    reportId: uuid("report_id"),
    /** Reason, duration, the fields changed. A removed message's text is kept here for 180 days. */
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("chat_moderation_actions_time_idx").on(t.createdAt), index("chat_moderation_actions_room_idx").on(t.roomId, t.createdAt)],
);

/** A student's own course, remembered with the room they chose for it. Grants nothing. */
export const chatCourseLinks = pgTable(
  "chat_course_links",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    courseId: uuid("course_id")
      .notNull()
      .references(() => courses.id, { onDelete: "cascade" }),
    roomId: uuid("room_id")
      .notNull()
      .references(() => chatRooms.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.courseId] }), index("chat_course_links_room_idx").on(t.roomId)],
);

export type User = typeof users.$inferSelect;
export type UserIdentity = typeof userIdentities.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type NewTask = typeof tasks.$inferInsert;
export type TaskSource = typeof taskSources.$inferSelect;
export type Course = typeof courses.$inferSelect;
export type CourseMerge = typeof courseMerges.$inferSelect;
export type Term = typeof terms.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type UserSettings = typeof userSettings.$inferSelect;
export type ImportBatch = typeof importBatches.$inferSelect;
export type ImportItem = typeof importItems.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type ChatInstitution = typeof chatInstitutions.$inferSelect;
export type ChatRoom = typeof chatRooms.$inferSelect;
export type ChatMembership = typeof chatMemberships.$inferSelect;
export type ChatApplication = typeof chatApplications.$inferSelect;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type ChatReport = typeof chatReports.$inferSelect;
