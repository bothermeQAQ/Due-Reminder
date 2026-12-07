-- Optional work is added like any other; the task keeps what the source says about it.
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "requirement" text DEFAULT 'required' NOT NULL;--> statement-breakpoint
-- The AI notice a student's latest decision answered. Left empty for every existing row: permission given
-- before 1.2 doesn't count, so nothing goes to the AI service until the student answers the current notice.
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "ai_notice" text;
