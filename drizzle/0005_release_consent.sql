ALTER TABLE "extraction_runs" ADD COLUMN "requested_by_integration_id" uuid;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_requested_by_integration_id_integrations_id_fk" FOREIGN KEY ("requested_by_integration_id") REFERENCES "public"."integrations"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Previous clients did not consistently identify the recipient. Require the new disclosure once.
UPDATE user_settings SET allow_ai_processing = false, allow_ai_for_gmail = false WHERE allow_ai_processing OR allow_ai_for_gmail;
--> statement-breakpoint
-- Older feed previews could include a complete short path. The host is enough for display.
UPDATE integrations SET config = config - 'feedUrlMasked' WHERE kind = 'canvas_ics' AND config ? 'feedUrlMasked';
