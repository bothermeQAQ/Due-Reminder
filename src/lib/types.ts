/**
 * API contract shared by the UI and the server (DTOs). The UI only talks to the server through
 * `src/lib/api.ts` using these types — so the frontend can be rebuilt without touching core logic.
 */
export type TaskType =
  | "assignment"
  | "homework"
  | "quiz"
  | "exam"
  | "midterm"
  | "final"
  | "project"
  | "presentation"
  | "paper"
  | "reading"
  | "lab"
  | "discussion"
  | "other";
export type DateStatus = "confirmed" | "time_assumed" | "derived" | "week_only" | "tbd";
export type SubmissionStatus = "unknown" | "not_submitted" | "submitted" | "graded" | "late" | "missing" | "excused";
export type IntegrationStatus = "not_connected" | "connected" | "syncing" | "error" | "authorization_required" | "configuration_required" | "unsupported";

export interface CourseRef {
  id: string;
  code: string;
  name: string | null;
  color: string;
  archived: boolean;
}

export interface TaskDTO {
  id: string;
  title: string;
  type: TaskType;
  /** What the source says: optional work is added like any other and marked "Optional". */
  requirement: "required" | "optional" | "conditional";
  course: CourseRef | null;
  description: string | null;
  releaseAt: string | null;
  startAt: string | null;
  dueAt: string | null;
  endAt: string | null;
  lateDueAt: string | null;
  /** The late deadline is a date with no time; lateDueAt is the end of that day. */
  lateAllDay: boolean;
  allDay: boolean;
  timezone: string;
  dateStatus: DateStatus;
  dateText: string | null;
  status: "open" | "done";
  completedAt: string | null;
  submissionStatus: SubmissionStatus;
  lifecycle: "active" | "cancelled" | "removed_at_source";
  url: string | null;
  confidence: number;
  needsReview: boolean;
  sourceTypes: string[];
  pendingConflicts: number;
  /** Reminder offsets for this task (null = inherited from course/user defaults; [] = off). */
  reminderOffsets: number[] | null;
  /** Most recent deadline change in the last 7 days, for "moved from …" annotations. */
  /** fromAllDay/toAllDay: the value is a date with no time. */
  recentChange: { field: string; from: string | null; to: string | null; fromAllDay: boolean; toAllDay: boolean; at: string; sourceType: string | null; kind: string } | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  isDemo: boolean;
}

export interface SourceDTO {
  id: string;
  sourceType: string;
  sourceLabel: string | null;
  sourceUrl: string | null;
  evidence: string | null;
  evidenceLocation: Record<string, unknown> | null;
  evidenceAt: string | null;
  observedTitle: string | null;
  observedDueAt: string | null;
  /** The source gave its due date with no time. */
  observedAllDay: boolean;
  observedLateDueAt: string | null;
  /** The source gave its late deadline as a date with no time. */
  observedLateAllDay: boolean;
  confidence: number;
  firstSeenAt: string;
  lastSeenAt: string;
  removedAt: string | null;
  ownsDueDate: boolean;
}

export interface ChangeDTO {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  /** For a deadline field: the value is a date with no time (shown without one). */
  oldAllDay: boolean;
  newAllDay: boolean;
  kind: string;
  sourceType: string | null;
  evidence: string | null;
  changedAt: string;
}

export interface ConflictDTO {
  id: string;
  taskId: string;
  taskTitle?: string;
  /** The task's own time zone, for a date with no time (in conflict lists). */
  timezone?: string;
  field: string;
  currentValue: string | null;
  proposedValue: string | null;
  /** For a deadline: the value is a date with no time. */
  currentAllDay: boolean;
  proposedAllDay: boolean;
  sourceType: string | null;
  evidence: string | null;
  reason: string;
  status: string;
  createdAt: string;
}

export interface TaskDetailDTO extends TaskDTO {
  sources: SourceDTO[];
  changes: ChangeDTO[];
  conflicts: ConflictDTO[];
}

export interface CourseDTO extends CourseRef {
  reminderOffsets: number[] | null;
  openCount: number;
  termId: string | null;
  aliases: string[];
  muted: boolean;
  hidden: boolean;
  taskCount: number;
  canvasCourseId: string | null;
  gradescopeCourseId: string | null;
}

export interface TermDTO {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  week1Start: string | null;
  finalsStart: string | null;
  finalsEnd: string | null;
  timezone: string;
}

/** A school's published term calendar, offered to students who name that school. */
export interface TermPresetDTO extends Omit<TermDTO, "id"> {
  id: string;
  school: string;
  schools: string[];
}

/** How a school divides its academic year, as it reports to IPEDS. */
export type CalendarSystem = "semester" | "quarter" | "trimester" | "4-1-4" | "other" | "varies" | "continuous";

/** A U.S. college from the federal IPEDS directory (id = IPEDS UNITID). */
export interface SchoolDTO {
  id: number;
  name: string;
  city: string;
  state: string;
  /** The school's web domain, e.g. "ucsd.edu". */
  web: string | null;
  calendar: CalendarSystem | null;
  /** 4 = four-year, 2 = two-year. */
  level: 2 | 4;
}

/** A term with typical dates for a calendar system, offered as an editable starting point. */
export interface TermTemplateDTO {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  week1Start: string | null;
  finalsStart: string | null;
  finalsEnd: string | null;
  /** The calendar system these dates are typical for. */
  calendar: "semester" | "quarter" | "4-1-4";
}

/** GET /api/terms */
export interface TermListDTO {
  terms: TermDTO[];
  /** Every published school calendar we have (filter by school name). */
  presets: TermPresetDTO[];
  /** The school saved in Settings, if any. */
  school: SchoolDTO | null;
  /** Published calendars for that school (verified dates). */
  schoolPresets: TermPresetDTO[];
  /** Typical dates for that school's calendar system, when it has no published calendar here. */
  typical: TermTemplateDTO[];
}

export interface CanvasSchoolDTO {
  name: string;
  domain: string;
}

export interface IntegrationDTO {
  id: string;
  kind: string;
  label: string;
  status: IntegrationStatus;
  target: string | null;
  config: Record<string, unknown>;
  autoSync: boolean;
  lastSyncedAt: string | null;
  lastSyncStatus: string | null;
  lastError: string | null;
  nextSyncAt: string | null;
  lastRun: { status: string; stats: Record<string, number>; startedAt: string; finishedAt: string | null; error: string | null } | null;
}

export interface IntegrationMethodDTO {
  id: string;
  name: string;
  description: string;
  available: boolean;
  unavailableReason?: string;
  verification: string;
}

export interface IntegrationCatalogDTO {
  kind: "canvas" | "gradescope" | "gmail" | "syllabus" | "web" | "spreadsheet" | "class_post";
  name: string;
  summary: string;
  status: IntegrationStatus;
  statusDetail: string;
  methods: IntegrationMethodDTO[];
  connections: IntegrationDTO[];
  notes: string[];
}

export interface ImportItemDTO {
  keepSeparate: boolean;
  canSeparate: boolean;
  id: string;
  decision: "pending" | "accepted" | "rejected";
  previewAction: string | null;
  previewNote: string | null;
  previewTaskId: string | null;
  resultTaskId: string | null;
  candidate: {
    title: string;
    type: TaskType;
    courseCode: string | null;
    courseName: string | null;
    dueAt: string | null;
    startAt: string | null;
    endAt: string | null;
    lateDueAt: string | null;
    lateAllDay: boolean;
    releaseAt: string | null;
    allDay: boolean;
    /** The source's time zone: a date with no time is named by its day there. */
    timezone: string | null;
    dateStatus: DateStatus;
    dateText: string | null;
    evidence: string;
    page: number | null;
    confidence: number;
    warnings: string[];
    extractor: string;
    intent: string | null;
    sourceUrl: string | null;
    edited: boolean;
  };
}

export interface ImportBatchDTO {
  id: string;
  sourceType: string;
  label: string;
  fileName: string | null;
  status: "pending_review" | "committed" | "discarded";
  createdAt: string;
  committedAt: string | null;
  referenceDate: string | null;
  meta: Record<string, unknown>;
  counts: { total: number; pending: number; accepted: number; rejected: number };
  items?: ImportItemDTO[];
}

export interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  taskId: string | null;
  createdAt: string;
  readAt: string | null;
  deliveries: Array<{ channel: string; status: string; lastError: string | null; sentAt: string | null }>;
}

/** The AI notice the apps show now: a yes counts only to this one (server: intelligence/consent.ts). */
export const AI_NOTICE = "ai-v2";

export interface SettingsDTO {
  user: { id: string; email: string; name: string | null; timezone: string; isDemo: boolean; demoExpiresAt: string | null };
  reminderOffsets: number[];
  channels: { inApp: boolean; email: boolean; push: boolean };
  notificationEmail: string | null;
  reminderEmails?: string[];
  digestEnabled: boolean;
  digestHour: number;
  overdueAlerts: boolean;
  changeAlerts: boolean;
  newTaskAlerts: boolean;
  syncIntervalMinutes: number;
  autoImportThreshold: number;
  aiDecisionAt?: string | null;
  allowAiProcessing: boolean;
  allowAiForGmail: boolean;
  currentTermId: string | null;
  school: string | null;
  /** IPEDS id of the school picked from the list (null when typed freely or not set). */
  schoolId: number | null;
  /** The student's Canvas address, e.g. "canvas.ucsd.edu", for links to its Calendar page. */
  canvasDomain: string | null;
  onboardedAt: string | null;
  tourSeen: { web: boolean; ios: boolean };
  /** Path of the private ICS subscription feed (null = disabled). Append to the app origin. */
  calendarFeedPath: string | null;
  capabilities: {
    emailConfigured: boolean;
    pushConfigured: boolean;
    vapidPublicKey: string | null;
    aiConfigured: boolean;
    ocrAvailable: boolean;
    gmailConfigured: boolean;
    canvasOAuthInstances: string[];
    schedulerMode: string;
  };
  pushSubscriptions: number;
}

export interface DashboardDTO {
  now: string;
  timezone: string;
  user: { name: string | null; isDemo: boolean };
  /** week: counted from the term's "week 1 begins" date (0 = days before it, as some schools' "Week 0"), null outside the term. */
  term: { name: string; week: number | null; inFinals: boolean; endDate: string } | null;
  onboarded: boolean;
  counts: { overdue: number; today: number; week: number; exams: number; review: number; conflicts: number; past: number };
  /** Past due within the last 14 days (or with an open late window), not complete. Due-today items are in `today`. */
  overdue: TaskDTO[];
  /** Everything happening today (deadlines and exams), including ones whose time already passed. */
  today: TaskDTO[];
  /** The next 7 days after today. */
  week: TaskDTO[];
  /** Exams in the next 30 days (also present in today/week when they fall there). */
  exams: TaskDTO[];
  /** Completed in the last 3 days (for a quick undo). */
  completed: TaskDTO[];
  needsDate: TaskDTO[];
  windows?: TaskDTO[];
  /** Older past items with unknown status (never alerted). */
  past: TaskDTO[];
  /** timezone: the task's own zone, for a date with no time. */
  recentChanges: Array<ChangeDTO & { taskId: string; taskTitle: string; timezone: string; course: CourseRef | null }>;
  conflicts: ConflictDTO[];
  pendingReviewItems: number;
  sources: Array<{ kind: string; name: string; status: IntegrationStatus; lastSyncedAt: string | null; detail: string }>;
  setup: Array<{ id: string; label: string; description: string; done: boolean; href: string }>;
}

export interface SummaryDTO {
  today: number;
  overdue: number;
  review: number;
  conflicts: number;
  unread: number;
  /** Connections that need the user (failing or signed out). */
  sourceProblems: Array<{ id: string; label: string; status: string }>;
  /** Unread class chat messages, leaving out muted chats. */
  chatUnread: number;
  /** Requests, reports and held messages waiting for this reviewer; null for students. */
  staffQueue: number | null;
}

export interface AppUserDTO {
  id: string;
  email: string;
  name: string | null;
  isDemo: boolean;
  demoExpiresAt: string | null;
  timezone: string;
}
