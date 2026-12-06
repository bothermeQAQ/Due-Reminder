ALTER TABLE "task_sources" ADD COLUMN "observed_late_all_day" boolean;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "late_all_day" boolean DEFAULT false NOT NULL;