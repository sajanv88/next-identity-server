ALTER TABLE "sso_providers" ADD COLUMN "added_from_setup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Every provider that exists now came before setup links, so none waits for one: each counts as
-- turned on, whatever it is now.
UPDATE "sso_providers" SET "enabled_at" = "created_at" WHERE "enabled_at" IS NULL;
