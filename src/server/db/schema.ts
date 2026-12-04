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
    timezone: text("timezone").notNull().default("America/Los_Angeles"),
    isDemo: boolean("is_demo").notNull().default(false),
    demoExpiresAt: ts("demo_expires_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(sql`lower(${t.email})`)],
);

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
  allowAiProcessing: boolean("allow_ai_processing").notNull().default(false),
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
    description: text("description"),
    releaseAt: ts("release_at"),
    startAt: ts("start_at"),
    dueAt: ts("due_at"),
    endAt: ts("end_at"),
    lateDueAt: ts("late_due_at"),
    allDay: boolean("all_day").notNull().default(false),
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
    observedLateDueAt: ts("observed_late_due_at"),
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
    /** auto | user | conflict_resolved */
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("integrations_user_idx").on(t.userId), index("integrations_next_sync_idx").on(t.nextSyncAt)],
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
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  codeVerifier: text("code_verifier"),
  integrationId: uuid("integration_id"),
  expiresAt: ts("expires_at").notNull(),
});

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

export type User = typeof users.$inferSelect;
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
