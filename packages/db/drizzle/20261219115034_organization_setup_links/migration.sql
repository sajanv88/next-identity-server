ALTER TYPE "organization_action_kind" ADD VALUE 'organization.setup_link';--> statement-breakpoint
ALTER TYPE "organization_action_kind" ADD VALUE 'organization.provider_add';--> statement-breakpoint
ALTER TYPE "organization_action_kind" ADD VALUE 'organization.provider_on';--> statement-breakpoint
CREATE TABLE "organization_setup_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"organization_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"session_hash" text,
	"created_by_client" text,
	"acting_user" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sso_providers" ADD COLUMN "test_until" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_setup_links_token_hash_key" ON "organization_setup_links" ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_setup_links_session_hash_key" ON "organization_setup_links" ("session_hash");--> statement-breakpoint
CREATE INDEX "organization_setup_links_organization_id_idx" ON "organization_setup_links" ("organization_id");--> statement-breakpoint
ALTER TABLE "organization_setup_links" ADD CONSTRAINT "organization_setup_links_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;