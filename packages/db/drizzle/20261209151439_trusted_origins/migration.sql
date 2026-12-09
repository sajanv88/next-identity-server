CREATE TABLE "trusted_origins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"origin" text NOT NULL,
	"label" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "trusted_origins_origin_key" ON "trusted_origins" ("origin");--> statement-breakpoint
CREATE INDEX "trusted_origins_created_at_idx" ON "trusted_origins" ("created_at");--> statement-breakpoint
ALTER TABLE "trusted_origins" ADD CONSTRAINT "trusted_origins_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;