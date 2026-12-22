ALTER TABLE "user_settings" ADD COLUMN "tour_web_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "tour_ios_seen_at" timestamp with time zone;--> statement-breakpoint
-- People already using the app don't get a tour of it after an update. They can open it from Settings.
UPDATE "user_settings" SET "tour_web_seen_at" = now(), "tour_ios_seen_at" = now() WHERE "onboarded_at" IS NOT NULL;
