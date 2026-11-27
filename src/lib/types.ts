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
}

export interface TaskDTO {
  id: string;
  title: string;
  type: TaskType;
  course: CourseRef | null;
  description: string | null;
  releaseAt: string | null;
  startAt: string | null;
  dueAt: string | null;
  endAt: string | null;
  lateDueAt: string | null;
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
  observedLateDueAt: string | null;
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
  kind: string;
  sourceType: string | null;
  evidence: string | null;
  changedAt: string;
}

export interface ConflictDTO {
  id: string;
  taskId: string;
  taskTitle?: string;
  field: string;
  currentValue: string | null;
  proposedValue: string | null;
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
  kind: "canvas" | "gradescope" | "gmail" | "syllabus" | "web";
  name: string;
  summary: string;
  status: IntegrationStatus;
  statusDetail: string;
  methods: IntegrationMethodDTO[];
  connections: IntegrationDTO[];
  notes: string[];
}

export interface ImportItemDTO {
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
    releaseAt: string | null;
    allDay: boolean;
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

export interface SettingsDTO {
  user: { id: string; email: string; name: string | null; timezone: string; isDemo: boolean; demoExpiresAt: string | null };
  reminderOffsets: number[];
  channels: { inApp: boolean; email: boolean; push: boolean };
  notificationEmail: string | null;
  digestEnabled: boolean;
  digestHour: number;
  overdueAlerts: boolean;
  changeAlerts: boolean;
  newTaskAlerts: boolean;
  syncIntervalMinutes: number;
  autoImportThreshold: number;
  allowAiProcessing: boolean;
  allowAiForGmail: boolean;
  currentTermId: string | null;
  capabilities: {
    emailConfigured: boolean;
    pushConfigured: boolean;
    vapidPublicKey: string | null;
    aiConfigured: boolean;
    aiModel: string | null;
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
  term: { name: string; week: number | null; inFinals: boolean } | null;
  stats: { dueToday: number; dueThisWeek: number; overdue: number; examsSoon: number; toReview: number; conflicts: number };
  nextUp: TaskDTO | null;
  setup: Array<{ id: string; label: string; description: string; done: boolean; href: string }>;
  today: TaskDTO[];
  upcoming: TaskDTO[];
  exams: TaskDTO[];
  overdue: TaskDTO[];
  completed: TaskDTO[];
  needsDate: TaskDTO[];
  recentChanges: Array<ChangeDTO & { taskId: string; taskTitle: string; course: CourseRef | null }>;
  conflicts: ConflictDTO[];
  pendingReviewItems: number;
  sources: Array<{ kind: string; name: string; status: IntegrationStatus; lastSyncedAt: string | null; detail: string }>;
}
