CREATE TABLE "course_offerings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offering_key" text NOT NULL,
	"institution" text,
	"term_name" text NOT NULL,
	"course_code" text NOT NULL,
	"course_name" text,
	"section" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "extraction_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cache_key" text NOT NULL,
	"scope" text NOT NULL,
	"user_id" uuid,
	"source_id" uuid,
	"source_version_id" uuid,
	"content_hash" text NOT NULL,
	"extractor" text NOT NULL,
	"contract_version" text,
	"instructions_version" text,
	"processing_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"provider" text,
	"model" text,
	"context" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error" text,
	"result" jsonb,
	"usage" jsonb,
	"timings" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "public_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_url" text NOT NULL,
	"kind" text NOT NULL,
	"offering_id" uuid,
	"current_version_id" uuid,
	"last_fetched_at" timestamp with time zone,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"fetch_lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"type" text NOT NULL,
	"requirement" text DEFAULT 'required' NOT NULL,
	"due_at" timestamp with time zone,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"date_status" text NOT NULL,
	"series_key" text,
	"rule" jsonb,
	"signature" text NOT NULL,
	"candidate" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"documents" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"repo_name" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "public_source_id" uuid;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "holidays" jsonb;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_source_id_public_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."public_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_source_version_id_source_versions_id_fk" FOREIGN KEY ("source_version_id") REFERENCES "public"."source_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_sources" ADD CONSTRAINT "public_sources_offering_id_course_offerings_id_fk" FOREIGN KEY ("offering_id") REFERENCES "public"."course_offerings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_obligations" ADD CONSTRAINT "source_obligations_run_id_extraction_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."extraction_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_versions" ADD CONSTRAINT "source_versions_source_id_public_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."public_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "course_offerings_key_idx" ON "course_offerings" USING btree ("offering_key");--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_cache_key_idx" ON "extraction_runs" USING btree ("cache_key");--> statement-breakpoint
CREATE INDEX "extraction_runs_queue_idx" ON "extraction_runs" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "extraction_runs_source_idx" ON "extraction_runs" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE INDEX "extraction_runs_user_idx" ON "extraction_runs" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "public_sources_url_idx" ON "public_sources" USING btree ("canonical_url");--> statement-breakpoint
CREATE UNIQUE INDEX "source_obligations_run_key_idx" ON "source_obligations" USING btree ("run_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "source_versions_hash_idx" ON "source_versions" USING btree ("source_id","content_hash");--> statement-breakpoint
CREATE INDEX "source_versions_source_idx" ON "source_versions" USING btree ("source_id","fetched_at");--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_public_source_id_public_sources_id_fk" FOREIGN KEY ("public_source_id") REFERENCES "public"."public_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integrations_public_source_idx" ON "integrations" USING btree ("public_source_id");