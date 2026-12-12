CREATE TABLE "locale_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1,
	"enabled" text[] NOT NULL,
	"default_locale" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locale_settings_single_row" CHECK ("id" = 1)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "locale_settings" ADD CONSTRAINT "locale_settings_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;