ALTER TABLE "sso_providers" ADD COLUMN "enabled_at" timestamp with time zone;--> statement-breakpoint
-- A provider that's on now has been on: only one added from a setup link and never on waits.
UPDATE "sso_providers" SET "enabled_at" = "created_at" WHERE NOT "disabled";
