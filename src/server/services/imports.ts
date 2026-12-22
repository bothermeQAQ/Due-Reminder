/**
 * Import Review: extracted candidates wait here until the user confirms them.
 *
 * Routing rule (`routeCandidates`) for syncs, a course website or repository's first sync included
 * (only a page naming another term than the student's goes to Review whole), and for files and pasted
 * text from apps that ask for it. Review is for exceptions:
 *   - structured platform data (Canvas ICS/API, Gradescope page) → applied directly
 *   - other items, a validated AI reading's included, with a day and confidence ≥ the user's threshold
 *     → applied directly. Code sets the confidence from what it could establish, so what it couldn't
 *     (only a week or no date, an open-ended series, a holiday, two readings that disagree, a date
 *     relative to an unknown day) stays below it.
 *   - items that update an already-known task (≥ 0.6) → applied (the engine itself turns uncertain
 *     disagreements into conflicts)
 *   - optional or conditional work, student posts that would change a deadline, a likely duplicate the
 *     student may keep apart, and everything else → Import Review
 */
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { z } from "zod";
import type { DB } from "../db/client";
import { importBatches, importItems, integrations, userSettings, type ImportBatch, type ImportItem } from "../db/schema";
import { ApiError } from "../errors";
import { isExamLike } from "@/lib/task-rules";
import { linkedExamTimes } from "../core/exam-times";
import { extractNumber } from "../core/normalize";
import { candidateSchema, DATE_STATUSES, TASK_TYPES, type Candidate, type SourceType } from "../core/types";
import { ingestCandidates, previewCandidates, type IngestItemResult, type SourceDates } from "../engine/ingest";
import type { ImportBatchDTO, ImportItemDTO } from "@/lib/types";

const PREVIEW_ACTION: Record<string, string> = {
  created: "create",
  updated: "update",
  unchanged: "duplicate",
  linked: "merge",
  conflict: "conflict",
  cancelled: "cancel",
  skipped_deleted: "skip",
  skipped_no_match: "skip",
  invalid: "invalid",
};

/** The dates a student can correct in review. */
const DATE_FIELDS = ["dueAt", "startAt", "lateDueAt"] as const;
type ReviewCandidate = Candidate & { edited?: boolean; originalTitle?: string; mergeInto?: string | null; sourceDates?: SourceDates };

const sameValue = (a: string | null | undefined, b: string | null | undefined) =>
  (!a && !b) || (!!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 60_000);
/** The student changed a date, or whether a deadline has a time. */
type ReviewDates = { [K in (typeof DATE_FIELDS)[number]]?: string | null } & { allDay?: boolean; lateAllDay?: boolean };
const datesDiffer = (a: ReviewDates, b: ReviewDates) =>
  DATE_FIELDS.some((k) => !sameValue(a[k], b[k])) || (!!a.dueAt && !!a.allDay !== !!b.allDay) || (!!a.lateDueAt && !!a.lateAllDay !== !!b.lateAllDay);

function previewNote(p: IngestItemResult, committed = false): string | null {
  const target = p.matchedTitle ?? p.title;
  if (p.action === "unchanged") return "Already imported — no changes.";
  if (p.action === "linked") return committed ? `Merged with “${target}”.` : `Suggested match: “${target}”.`;
  if (p.action === "updated") return `${committed ? "Updated" : "Updates"} “${target}” · ${p.changes?.join(", ")}`;
  if (p.action === "conflict") return `Disagrees with “${target}” · ${p.note}`;
  if (p.action === "created" && p.possibleTaskTitle) return `Possible duplicate of “${p.possibleTaskTitle}”.`;
  if (p.action === "skipped_deleted") return "You deleted this task earlier; it won't be re-created.";
  if (p.action === "skipped_no_match") return p.note ?? "No matching task.";
  if (p.action === "cancelled") return committed ? `Cancelled “${target}”.` : `Will mark “${target}” as cancelled.`;
  return p.note ?? null;
}

export async function createBatch(
  db: DB,
  userId: string,
  args: { sourceType: SourceType; label: string; fileName?: string | null; contentHash?: string | null; integrationId?: string | null; referenceDate?: Date | null; termId?: string | null; meta?: Record<string, unknown>; candidates: Candidate[] },
): Promise<string> {
  // Concrete items first (by date), undated next, generated recurring series last.
  const rank = (c: Candidate) => (c.seriesKey ? 2 : c.dueAt || c.startAt ? 0 : 1);
  args = { ...args, candidates: [...args.candidates].sort((a, b) => rank(a) - rank(b) || (a.dueAt ?? a.startAt ?? "").localeCompare(b.dueAt ?? b.startAt ?? "")) };
  let preview = args.candidates.length ? await previewCandidates(db, userId, args.candidates, { integrationId: args.integrationId }) : [];
  // A calendar entry that was cancelled before it was ever added leaves nothing to decide.
  const listed = args.candidates.map((c, i) => !(c.intent === "cancellation" && c.evidenceLocation?.uid && preview[i].action === "skipped_no_match"));
  args.candidates = args.candidates.filter((_, i) => listed[i]);
  preview = preview.filter((_, i) => listed[i]);
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    const [batch] = await tx
      .insert(importBatches)
      .values({
        userId,
        sourceType: args.sourceType,
        integrationId: args.integrationId ?? null,
        label: args.label.slice(0, 200),
        fileName: args.fileName ?? null,
        contentHash: args.contentHash ?? null,
        referenceDate: args.referenceDate ?? null,
        termId: args.termId ?? null,
        meta: args.meta ?? {},
      })
      .returning();
    if (args.candidates.length) {
      await tx.insert(importItems).values(
        args.candidates.map((c, i) => {
          const p = preview[i];
          const action = PREVIEW_ACTION[p?.action ?? "created"] ?? "create";
          // Default selection: confident new/updated items are pre-checked; duplicates & low confidence are not.
          const decision = action === "duplicate" || action === "skip" || action === "invalid" ? "rejected" : c.confidence >= 0.5 ? "accepted" : "pending";
          return {
            userId,
            batchId: batch.id,
            candidate: c as unknown as Record<string, unknown>,
            decision,
            previewAction: action,
            previewTaskId: p?.taskId ?? p?.possibleTaskId ?? null,
            previewNote: p ? previewNote(p) : null,
            position: i,
          };
        }),
      );
    }
    return batch.id;
  });
}

/** Identity of a review item: the same source item with the same date and title. A changed date or title is new content. */
function reviewKey(c: Pick<Candidate, "sourceType" | "externalId" | "dueAt" | "startAt" | "title" | "timezone">): string {
  // The day and time as the source states them: the same words read in another zone are not new.
  const at = c.dueAt ?? c.startAt ?? "";
  const local = at && c.timezone ? DateTime.fromISO(at, { zone: c.timezone }) : null;
  return [c.sourceType, c.externalId, local?.isValid ? local.toFormat("yyyy-MM-dd'T'HH:mm") : at, c.title.trim().toLowerCase()].join("|");
}

/**
 * Items that must not be queued again: anything still waiting in an open review, anything the user
 * rejected, anything they left out when they added the rest, and everything in a review the user
 * discarded. Without this, every background sync of a web page re-queued the same rejected items
 * (audit C3), and items left unticked came back after every sync.
 */
async function alreadyReviewedKeys(db: DB, userId: string, integrationId: string | null): Promise<Set<string>> {
  const decided = or(
    eq(importBatches.status, "discarded"),
    eq(importItems.decision, "rejected"),
    and(eq(importBatches.status, "committed"), ne(importItems.decision, "accepted")),
  );
  const rows = await db
    .select({ c: importItems.candidate })
    .from(importItems)
    .innerJoin(importBatches, eq(importBatches.id, importItems.batchId))
    .where(and(eq(importItems.userId, userId), or(eq(importBatches.status, "pending_review"), integrationId ? and(eq(importBatches.integrationId, integrationId), decided) : decided)));
  return new Set(rows.map((r) => reviewKey(r.c as unknown as Candidate)));
}

export async function routeCandidates(
  db: DB,
  userId: string,
  candidates: Candidate[],
  opts: {
    integrationId?: string | null;
    sourceType: SourceType;
    label: string;
    bulk?: boolean;
    forceReview?: boolean;
    /** What the review records about a file or pasted text, when something goes to Review. */
    batch?: { fileName?: string | null; contentHash?: string | null; referenceDate?: Date | null; termId?: string | null; meta?: Record<string, unknown> };
  },
): Promise<{ applied: number; created: number; updated: number; conflicts: number; review: number; batchId: string | null }> {
  if (candidates.length === 0) return { applied: 0, created: 0, updated: 0, conflicts: 0, review: 0, batchId: null };
  const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
  const threshold = settings?.autoImportThreshold ?? 0.8;
  const auto: Candidate[] = [];
  const review: Candidate[] = [];
  // What the user already decided on (rejected / discarded / still waiting) is neither queued again
  // nor applied behind their back on the next sync. New content (a changed date or title) is.
  const seen = await alreadyReviewedKeys(db, userId, opts.integrationId ?? null);
  candidates = candidates.filter((c) => !seen.has(reviewKey(c)));
  if (candidates.length === 0) return { applied: 0, created: 0, updated: 0, conflicts: 0, review: 0, batchId: null };
  if (opts.forceReview) review.push(...candidates);
  else {
    const preview = await previewCandidates(db, userId, candidates, { integrationId: opts.integrationId });
    candidates.forEach((c, i) => {
      const p = preview[i];
      // A cancelled calendar entry the student never had.
      if (c.intent === "cancellation" && c.evidenceLocation?.uid && p.action === "skipped_no_match") return;
      const known = ["updated", "unchanged", "linked", "cancelled", "conflict", "skipped_deleted"].includes(p.action);
      if ((c.sourceType === "web" || c.sourceType === "github" || c.sourceType === "schedule_table") && p.canSeparate) review.push(c);
      // A class forum, emailed or pasted, carries student posts too: a student's guess must never move a
      // deadline on its own.
      else if ((c.evidenceLocation?.forum || c.sourceType === "class_post") && p.action !== "unchanged") review.push(c);
      // The student decides whether optional or conditional work belongs in the planner.
      else if ((c.requirement === "optional" || c.requirement === "conditional") && p.action !== "unchanged") review.push(c);
      else if (c.extractor === "structured" && !(c.sourceType === "schedule_table" && c.dateStatus === "tbd")) auto.push(c);
      // No date at all: nothing to plan around until the source or the student gives one. A week is added as
      // the week it is, without a made-up day.
      else if (c.dateStatus === "tbd" && p.action !== "unchanged") review.push(c);
      else if (c.confidence >= threshold) auto.push(c);
      else if (known && (c.confidence >= 0.6 || p.action === "unchanged")) auto.push(c);
      else if (p.action === "skipped_no_match" || p.action === "invalid") return;
      else review.push(c);
    });
  }
  const res = auto.length ? await ingestCandidates(db, userId, auto, { integrationId: opts.integrationId, notify: true, bulk: opts.bulk }) : null;
  let batchId: string | null = null;
  if (review.length) batchId = await createBatch(db, userId, { referenceDate: new Date(), ...opts.batch, sourceType: opts.sourceType, label: opts.label, integrationId: opts.integrationId, candidates: review });
  return {
    applied: auto.length,
    created: res?.stats.created ?? 0,
    updated: res?.stats.updated ?? 0,
    conflicts: res?.stats.conflicts ?? 0,
    review: review.length,
    batchId,
  };
}

function itemDTO(i: ImportItem): ImportItemDTO {
  const c = i.candidate as unknown as Candidate & { edited?: boolean };
  return {
    id: i.id,
    keepSeparate: i.candidate.mergeInto === "new",
    canSeparate: false,
    decision: i.decision as ImportItemDTO["decision"],
    previewAction: i.previewAction,
    previewNote: i.previewNote,
    previewTaskId: i.previewTaskId,
    resultTaskId: i.resultTaskId,
    candidate: {
      title: c.title,
      type: c.type,
      courseCode: c.course?.code ?? null,
      courseName: c.course?.name ?? null,
      dueAt: c.dueAt ?? null,
      startAt: c.startAt ?? null,
      endAt: c.endAt ?? null,
      lateDueAt: c.lateDueAt ?? null,
      lateAllDay: !!c.lateDueAt && !!c.lateAllDay,
      releaseAt: c.releaseAt ?? null,
      allDay: c.allDay ?? false,
      timezone: c.timezone ?? null,
      dateStatus: c.dateStatus,
      dateText: c.dateText ?? null,
      evidence: c.evidence,
      page: ((c.evidenceLocation ?? {}) as { page?: number }).page ?? null,
      confidence: c.confidence,
      warnings: c.requirement === "optional" ? [...new Set(["Optional.", ...(c.warnings ?? [])])]
        : c.requirement === "conditional" && !c.warnings?.some(w => w.startsWith("Only "))
          ? ["Only applies in some cases.", ...(c.warnings ?? [])] : c.warnings ?? [],
      extractor: c.extractor ?? "rules",
      intent: c.intent ?? null,
      sourceUrl: c.sourceUrl ?? null,
      edited: !!c.edited,
    },
  };
}

function batchDTO(b: ImportBatch, items: ImportItem[], withItems: boolean): ImportBatchDTO {
  return {
    id: b.id,
    sourceType: b.sourceType,
    label: b.label,
    fileName: b.fileName,
    status: b.status as ImportBatchDTO["status"],
    createdAt: b.createdAt.toISOString(),
    committedAt: b.committedAt?.toISOString() ?? null,
    referenceDate: b.referenceDate?.toISOString() ?? null,
    meta: b.meta,
    counts: {
      total: items.length,
      pending: items.filter((i) => i.decision === "pending").length,
      accepted: items.filter((i) => i.decision === "accepted").length,
      rejected: items.filter((i) => i.decision === "rejected").length,
    },
    items: withItems ? items.map(itemDTO) : undefined,
  };
}

export async function listBatches(db: DB, userId: string, status?: string): Promise<ImportBatchDTO[]> {
  const batches = await db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.userId, userId), status ? eq(importBatches.status, status) : undefined))
    .orderBy(desc(importBatches.createdAt))
    .limit(50);
  if (!batches.length) return [];
  const items = await db.select().from(importItems).where(and(eq(importItems.userId, userId), inArray(importItems.batchId, batches.map((b) => b.id))));
  return batches.map((b) => batchDTO(b, items.filter((i) => i.batchId === b.id), false));
}

export async function getBatch(db: DB, userId: string, id: string): Promise<ImportBatchDTO> {
  const [b] = await db.select().from(importBatches).where(and(eq(importBatches.id, id), eq(importBatches.userId, userId)));
  if (!b) throw new ApiError(404, "Import not found.");
  const items = await db.select().from(importItems).where(and(eq(importItems.batchId, id), eq(importItems.userId, userId))).orderBy(importItems.position);
  const dto = batchDTO(b, items, true);
  if (b.status === "pending_review") {
    // Replay the selected rows in commit order. An edit to one row can change a later match.
    const selected = items.filter((i) => i.decision === "accepted");
    const { cands, forceTaskIds, originalTitles, sourceDates } = prepareReview(selected);
    const results = selected.length ? await previewCandidates(db, userId, cands, { integrationId: b.integrationId, forceTaskIds, originalTitles, sourceDates }) : [];
    const byId = new Map(selected.map((item, i) => [item.id, results[i]]));
    for (const item of dto.items!) {
      const result = byId.get(item.id);
      if (!result) continue;
      item.previewAction = PREVIEW_ACTION[result.action];
      item.previewNote = previewNote(result);
      item.canSeparate = !!result.canSeparate;
      item.keepSeparate = item.keepSeparate && result.action === "created";
    }
  }
  return dto;
}

export async function pendingReviewCount(db: DB, userId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(importItems)
    .innerJoin(importBatches, eq(importBatches.id, importItems.batchId))
    .where(and(eq(importItems.userId, userId), eq(importBatches.status, "pending_review"), inArray(importItems.decision, ["pending", "accepted"])));
  return Number(r?.n ?? 0);
}

const isoN = z.string().datetime({ offset: true }).nullable();
export const itemPatchSchema = z.object({
  decision: z.enum(["pending", "accepted", "rejected"]).optional(),
  title: z.string().trim().min(1).max(300).optional(),
  type: z.enum(TASK_TYPES).optional(),
  courseCode: z.string().trim().max(60).nullable().optional(),
  courseName: z.string().trim().max(200).nullable().optional(),
  dueAt: isoN.optional(),
  lateDueAt: isoN.optional(),
  lateAllDay: z.boolean().optional(),
  startAt: isoN.optional(),
  endAt: isoN.optional(),
  allDay: z.boolean().optional(),
  dateStatus: z.enum(DATE_STATUSES).optional(),
  dateText: z.string().max(200).nullable().optional(),
  /** "new" forces creation; a task id forces merge into that task. */
  mergeInto: z.union([z.literal("new"), z.string().uuid()]).nullable().optional(),
});

async function lockPendingBatch(tx: DB, userId: string, batchId: string) {
  const [batch] = await tx.select().from(importBatches)
    .where(and(eq(importBatches.id, batchId), eq(importBatches.userId, userId))).for("update");
  if (!batch) throw new ApiError(404, "Import not found.");
  if (batch.status !== "pending_review") throw new ApiError(409, "This import was already finished.");
  return batch;
}

export async function updateItem(db: DB, userId: string, batchId: string, itemId: string, patch: z.infer<typeof itemPatchSchema>) {
  await db.transaction(async (tx) => {
    await lockPendingBatch(tx, userId, batchId);
    const [item] = await tx.select().from(importItems).where(and(eq(importItems.id, itemId), eq(importItems.batchId, batchId), eq(importItems.userId, userId)));
    if (!item) throw new ApiError(404, "Item not found.");
    const c = { ...(item.candidate as unknown as ReviewCandidate) };
    // Remember what the source itself said before the first date edit. The source is recorded as
    // having said that (so an unchanged page doesn't "change" the date back), and the student's
    // date is theirs: a later real change at the source becomes a question, not an overwrite.
    const lateAllDay = patch.lateDueAt !== undefined ? !!patch.lateDueAt && !!patch.lateAllDay : !!c.lateAllDay;
    // Review edits the start when an exam has only a start. A separate hand-in time stays independent.
    const startOnly = !c.dueAt && c.startAt && c.dateStatus !== "week_only" && isExamLike({ type: c.type, startAt: c.startAt });
    const previousDate = startOnly ? c.startAt : c.dueAt;
    const movesDate = patch.dueAt !== undefined && !sameValue(previousDate, patch.dueAt);
    if (movesDate || datesDiffer(c, { ...c, ...patch, lateAllDay })) {
      c.sourceDates ??= { dueAt: c.dueAt ?? null, allDay: !!c.allDay, startAt: c.startAt ?? null, lateDueAt: c.lateDueAt ?? null, lateAllDay: !!c.lateAllDay, releaseAt: c.releaseAt ?? null, dateStatus: c.dateStatus };
    }
    if (patch.dueAt !== undefined && movesDate) {
      if (c.dateStatus === "week_only" && patch.dueAt) {
        c.startAt = null;
        c.endAt = null;
      } else if (c.startAt && previousDate) {
        const exam = { type: c.type, startAt: new Date(c.startAt), dueAt: new Date(previousDate),
          endAt: c.endAt && c.timezone ? new Date(c.endAt) : null, timezone: c.timezone ?? "UTC", dateStatus: c.dateStatus };
        const linked = linkedExamTimes(exam, patch.dueAt ? new Date(patch.dueAt) : null, patch.allDay ?? !!c.allDay);
        if ("startAt" in linked) {
          c.startAt = linked.startAt?.toISOString() ?? null;
          c.endAt = linked.endAt?.toISOString() ?? null;
        }
      }
    }
    if (patch.title !== undefined && patch.title !== c.title) {
      c.originalTitle ??= c.title;
      if (c.originalTitle === patch.title) delete c.originalTitle;
      c.number = extractNumber(patch.title);
    }
    let edited = false;
    for (const k of ["title", "type", "dueAt", "lateDueAt", "startAt", "endAt", "allDay", "dateStatus", "dateText"] as const) {
      if (patch[k] !== undefined) {
        (c as Record<string, unknown>)[k] = patch[k];
        edited = true;
      }
    }
    // A late deadline the student enters has the time they entered.
    if (patch.lateDueAt !== undefined) c.lateAllDay = lateAllDay;
    if (patch.courseCode !== undefined || patch.courseName !== undefined) {
      c.course = { ...(c.course ?? {}), ...(patch.courseCode !== undefined && { code: patch.courseCode }), ...(patch.courseName !== undefined && { name: patch.courseName }) };
      edited = true;
    }
    if (patch.dueAt === null && !c.startAt && !c.endAt) {
      c.dateStatus = patch.dateStatus ?? "tbd";
      c.dateText = patch.dateText ?? null;
    } else if (patch.dueAt) {
      c.dateStatus = patch.dateStatus ?? "confirmed";
      c.dateText = patch.dateText ?? null;
    }
    if (edited) c.edited = true;
    if (patch.mergeInto !== undefined) c.mergeInto = patch.mergeInto;
    const valid = candidateSchema.safeParse(c);
    if (!valid.success) throw new ApiError(400, `Invalid edit: ${valid.error.issues[0]?.message}`);
    await tx
      .update(importItems)
      .set({ candidate: c as unknown as Record<string, unknown>, decision: patch.decision ?? (edited ? "accepted" : item.decision) })
      .where(eq(importItems.id, itemId));
  });
}

export async function setAllDecisions(db: DB, userId: string, batchId: string, decision: "accepted" | "rejected") {
  await db.transaction(async (tx) => {
    await lockPendingBatch(tx, userId, batchId);
    await tx.update(importItems).set({ decision }).where(and(eq(importItems.batchId, batchId), eq(importItems.userId, userId)));
  });
}

function prepareReview(accepted: ImportItem[]) {
  const forceTaskIds: Record<number, string> = {};
  const originalTitles: Record<number, string> = {};
  const sourceDates: Record<number, SourceDates> = {};
  const cands = accepted.map((i, idx) => {
    const c = i.candidate as unknown as ReviewCandidate;
    if (c.mergeInto) forceTaskIds[idx] = c.mergeInto;
    // The user reviewed it: it is now a confirmed statement.
    const { edited, mergeInto, originalTitle, sourceDates: original, ...rest } = c;
    if (originalTitle) originalTitles[idx] = originalTitle;
    if (original && datesDiffer(original, rest)) sourceDates[idx] = original;
    void mergeInto;
    return { ...rest, confidence: Math.max(rest.confidence, edited ? 0.95 : 0.85), extractor: rest.extractor } as Candidate;
  });
  return { cands, forceTaskIds, originalTitles, sourceDates };
}

export async function commitBatch(db: DB, userId: string, batchId: string) {
  return db.transaction(async (tx) => {
    const batch = await lockPendingBatch(tx, userId, batchId);
    const accepted = await tx.select().from(importItems)
      .where(and(eq(importItems.batchId, batchId), eq(importItems.userId, userId), eq(importItems.decision, "accepted")))
      .orderBy(importItems.position);
    const { cands, forceTaskIds, originalTitles, sourceDates } = prepareReview(accepted);
    const res = cands.length ? await ingestCandidates(tx, userId, cands, {
      importBatchId: batchId, integrationId: batch.integrationId, notify: true, bulk: cands.length > 3, forceTaskIds, originalTitles, sourceDates,
    }) : null;
    for (const [idx, result] of (res?.results ?? []).entries()) {
      await tx.update(importItems).set({
        resultTaskId: result.taskId ?? null,
        previewTaskId: result.possibleTaskId ?? result.taskId ?? null,
        previewAction: PREVIEW_ACTION[result.action],
        previewNote: previewNote(result, true),
      }).where(eq(importItems.id, accepted[idx].id));
    }
    await tx.update(importBatches).set({ status: "committed", committedAt: new Date() }).where(eq(importBatches.id, batchId));
    // A reviewed web source is trusted for future automatic syncs.
    if (batch.integrationId) {
      const [integ] = await tx.select().from(integrations).where(eq(integrations.id, batch.integrationId));
      if (integ && integ.kind === "web" && !integ.config.reviewed) await tx.update(integrations).set({ config: { ...integ.config, reviewed: true } }).where(eq(integrations.id, integ.id));
    }
    return { stats: res?.stats ?? null, results: res?.results ?? [] };
  });
}

export async function discardBatch(db: DB, userId: string, batchId: string) {
  const r = await db.update(importBatches).set({ status: "discarded" }).where(and(eq(importBatches.id, batchId), eq(importBatches.userId, userId), eq(importBatches.status, "pending_review"))).returning();
  if (!r.length) throw new ApiError(404, "Import not found or already finished.");
  // Discarding the first review of a web page is still a review: later syncs only queue changed items (audit C4).
  const integrationId = r[0].integrationId;
  if (integrationId) {
    const [integ] = await db.select().from(integrations).where(and(eq(integrations.id, integrationId), eq(integrations.userId, userId)));
    if (integ && integ.kind === "web" && !integ.config.reviewed) await db.update(integrations).set({ config: { ...integ.config, reviewed: true } }).where(eq(integrations.id, integ.id));
  }
}

export async function findPreviousImport(db: DB, userId: string, hash: string) {
  const [prev] = await db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.userId, userId), eq(importBatches.contentHash, hash), inArray(importBatches.status, ["committed", "pending_review"])))
    .orderBy(desc(importBatches.createdAt))
    .limit(1);
  return prev ?? null;
}

export function referenceFrom(input: string | null | undefined, tz: string): DateTime {
  const d = input ? DateTime.fromISO(input, { zone: tz }) : DateTime.now().setZone(tz);
  return d.isValid ? d : DateTime.now().setZone(tz);
}
