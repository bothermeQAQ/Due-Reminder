CREATE TABLE "password_resets" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "courses" ALTER COLUMN "color" SET DEFAULT '#3D6E9E';--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "reminder_offsets" jsonb;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "reminder_offsets" jsonb;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "school" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "onboarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "calendar_token" text;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "password_resets_user_idx" ON "password_resets" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_settings_calendar_token_idx" ON "user_settings" USING btree ("calendar_token");--> statement-breakpoint
-- Accounts that existed before onboarding was introduced are treated as onboarded.
UPDATE "user_settings" SET "onboarded_at" = now() WHERE "onboarded_at" IS NULL;--> statement-breakpoint
-- Move V1 course colours to the V2 muted palette (see src/lib/course-colors.ts).
UPDATE "courses" SET "color" = CASE lower("color")
  WHEN '#2563eb' THEN '#3D6E9E' WHEN '#16a34a' THEN '#3F7F55' WHEN '#dc2626' THEN '#A6435A'
  WHEN '#9333ea' THEN '#8A4F7D' WHEN '#ea580c' THEN '#B4552D' WHEN '#0891b2' THEN '#2F7F7A'
  WHEN '#c026d3' THEN '#6B5A8E' WHEN '#65a30d' THEN '#5C7A2E' WHEN '#db2777' THEN '#A6435A'
  WHEN '#0d9488' THEN '#2F7F7A' WHEN '#4f46e5' THEN '#55697F' WHEN '#ca8a04' THEN '#8F6B1D'
  ELSE "color" END;
