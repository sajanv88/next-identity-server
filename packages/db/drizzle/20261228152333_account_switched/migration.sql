ALTER TYPE "activity_event_type" ADD VALUE 'account_switched';--> statement-breakpoint
ALTER TABLE "activity_events" ADD COLUMN "previous_user_id" uuid;