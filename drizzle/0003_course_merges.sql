CREATE TABLE "course_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"survivor_id" uuid NOT NULL,
	"survivor_before" jsonb NOT NULL,
	"merged" jsonb NOT NULL,
	"moved_tasks" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "course_merges" ADD CONSTRAINT "course_merges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_merges_user_idx" ON "course_merges" USING btree ("user_id");