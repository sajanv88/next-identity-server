CREATE TYPE "organization_action_kind" AS ENUM('organization.create', 'organization.rename', 'organization.domains', 'organization.domains_verified', 'organization.domain_remove', 'organization.delete', 'organization.platform_change');--> statement-breakpoint
CREATE TABLE "organization_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"organization_id" uuid NOT NULL,
	"action" "organization_action_kind" NOT NULL,
	"actor_user_id" uuid,
	"actor_client_id" text,
	"acting_user" text,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1,
	"platform_client_id" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_settings_single_row" CHECK ("id" = 1)
);
--> statement-breakpoint
ALTER TABLE "admin_actions" ADD COLUMN "organization_id" uuid;--> statement-breakpoint
ALTER TABLE "admin_actions" ADD COLUMN "acting_user" text;--> statement-breakpoint
CREATE INDEX "admin_actions_organization_id_created_at_idx" ON "admin_actions" ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "organization_actions_organization_id_created_at_idx" ON "organization_actions" ("organization_id","created_at");--> statement-breakpoint
ALTER TABLE "organization_actions" ADD CONSTRAINT "organization_actions_actor_user_id_users_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_platform_client_id_fkey" FOREIGN KEY ("platform_client_id") REFERENCES "oauth_clients"("client_id") ON DELETE SET NULL;