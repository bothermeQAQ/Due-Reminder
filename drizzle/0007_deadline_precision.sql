ALTER TABLE "task_changes" ADD COLUMN IF NOT EXISTS "old_all_day" boolean;--> statement-breakpoint
ALTER TABLE "task_changes" ADD COLUMN IF NOT EXISTS "new_all_day" boolean;--> statement-breakpoint
ALTER TABLE "task_conflicts" ADD COLUMN IF NOT EXISTS "current_all_day" boolean;--> statement-breakpoint
ALTER TABLE "task_conflicts" ADD COLUMN IF NOT EXISTS "proposed_all_day" boolean;--> statement-breakpoint
ALTER TABLE "task_sources" ADD COLUMN IF NOT EXISTS "observed_all_day" boolean;--> statement-breakpoint
ALTER TABLE "task_sources" ADD COLUMN IF NOT EXISTS "observed_late_all_day" boolean;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "late_all_day" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Rows written before precision was kept. Each date gets the precision recorded facts give it: the task's
-- own all_day, a source's time_assumed status, Canvas's "(all day)" events, and source types that always
-- state a time (Canvas, Gradescope). Otherwise a value stored at 11:59 PM, the end of day the app stores for a
-- date with no time, counts as a date: no time is shown that a source may never have stated. Nothing that
-- existed is changed; only the new columns are filled.
UPDATE "tasks" t SET "late_all_day" = true
WHERE t."late_due_at" IS NOT NULL
  AND t."timezone" IN (SELECT name FROM pg_timezone_names)
  AND to_char(t."late_due_at" AT TIME ZONE t."timezone", 'HH24:MI') = '23:59'
  AND EXISTS (SELECT 1 FROM "task_sources" s WHERE s."task_id" = t."id" AND s."observed_late_due_at" = t."late_due_at" AND s."source_type" NOT IN ('canvas_api', 'canvas_ics', 'gradescope_import', 'gradescope_email', 'manual'))
  AND NOT EXISTS (SELECT 1 FROM "task_sources" s WHERE s."task_id" = t."id" AND s."observed_late_due_at" = t."late_due_at" AND s."source_type" IN ('canvas_api', 'canvas_ics', 'gradescope_import', 'gradescope_email'))
  AND NOT EXISTS (SELECT 1 FROM "task_changes" c WHERE c."task_id" = t."id" AND c."field" = 'late_due_at' AND c."kind" = 'user');--> statement-breakpoint
UPDATE "task_sources" s SET "observed_all_day" = CASE
    WHEN (t."due_source_id" = s."id" OR s."source_type" = 'manual') AND s."observed_due_at" = t."due_at" THEN t."all_day"
    WHEN s."observed_date_status" = 'time_assumed' THEN true
    ELSE (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN s."source_type" = 'canvas_ics' THEN coalesce(s."evidence", '') LIKE '%(all day)'
      WHEN s."source_type" IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((s."observed_due_at") AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END) END
FROM "tasks" t WHERE t."id" = s."task_id" AND s."observed_due_at" IS NOT NULL;--> statement-breakpoint
UPDATE "task_sources" s SET "observed_late_all_day" = (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN s."source_type" = 'canvas_ics' THEN coalesce(s."evidence", '') LIKE '%(all day)'
      WHEN s."source_type" IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((s."observed_late_due_at") AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END)
FROM "tasks" t WHERE t."id" = s."task_id" AND s."observed_late_due_at" IS NOT NULL;--> statement-breakpoint
UPDATE "task_changes" c SET
  "old_all_day" = CASE WHEN c."old_value" IS NULL OR c."old_value" !~ '^\d{4}-\d{2}-\d{2}T' THEN NULL
    WHEN c."field" = 'due_at' AND c."old_value"::timestamptz = t."due_at" THEN t."all_day"
    WHEN c."field" = 'late_due_at' AND c."old_value"::timestamptz = t."late_due_at" THEN t."late_all_day"
    ELSE (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN c."source_type" = 'canvas_ics' THEN coalesce(c."evidence", '') LIKE '%(all day)'
      WHEN c."source_type" IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((c."old_value"::timestamptz) AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END) END,
  "new_all_day" = CASE WHEN c."new_value" IS NULL OR c."new_value" !~ '^\d{4}-\d{2}-\d{2}T' THEN NULL
    WHEN c."field" = 'due_at' AND c."new_value"::timestamptz = t."due_at" THEN t."all_day"
    WHEN c."field" = 'late_due_at' AND c."new_value"::timestamptz = t."late_due_at" THEN t."late_all_day"
    ELSE (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN c."source_type" = 'canvas_ics' THEN coalesce(c."evidence", '') LIKE '%(all day)'
      WHEN c."source_type" IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((c."new_value"::timestamptz) AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END) END
FROM "tasks" t WHERE t."id" = c."task_id" AND c."field" IN ('due_at', 'late_due_at');--> statement-breakpoint
UPDATE "task_conflicts" k SET
  "current_all_day" = CASE WHEN k."current_value" IS NULL OR k."current_value" !~ '^\d{4}-\d{2}-\d{2}T' THEN NULL
    WHEN k."current_value"::timestamptz = t."due_at" THEN t."all_day"
    ELSE (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN NULL = 'canvas_ics' THEN coalesce(NULL, '') LIKE '%(all day)'
      WHEN NULL IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((k."current_value"::timestamptz) AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END) END,
  "proposed_all_day" = CASE WHEN k."proposed_value" IS NULL OR k."proposed_value" !~ '^\d{4}-\d{2}-\d{2}T' THEN NULL
    WHEN s."observed_due_at" = k."proposed_value"::timestamptz AND s."observed_all_day" IS NOT NULL THEN s."observed_all_day"
    ELSE (CASE WHEN t."timezone" NOT IN (SELECT name FROM pg_timezone_names) THEN false
      WHEN k."source_type" = 'canvas_ics' THEN coalesce(k."evidence", '') LIKE '%(all day)'
      WHEN k."source_type" IN ('canvas_api', 'gradescope_import', 'gradescope_email') THEN false
      ELSE to_char((k."proposed_value"::timestamptz) AT TIME ZONE t."timezone", 'HH24:MI') = '23:59' END) END
FROM "tasks" t, "task_conflicts" k2 LEFT JOIN "task_sources" s ON s."id" = k2."source_id"
WHERE k2."id" = k."id" AND t."id" = k."task_id" AND k."field" = 'due_at';
