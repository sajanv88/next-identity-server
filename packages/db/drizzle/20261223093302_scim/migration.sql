CREATE TABLE "scim_connection_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"connection_key" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decommissioned_at" timestamp with time zone,
	"decommission_status" text DEFAULT 'active' NOT NULL,
	"decommission_cursor_user_id" text,
	"decommission_reconciled_user_count" integer DEFAULT 0 NOT NULL,
	"decommission_batch_count" integer DEFAULT 0 NOT NULL,
	"decommission_revision" integer DEFAULT 0 NOT NULL,
	"decommission_completed_at" timestamp with time zone,
	"decommission_lease_id" text,
	"decommission_lease_expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scim_group_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"group_id" uuid NOT NULL,
	"scim_user_id" uuid NOT NULL,
	"membership_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"display_name" text NOT NULL,
	"display_name_key" text NOT NULL,
	"external_id" text,
	"external_id_key" text,
	"order_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_identity_tombstones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"external_id" text NOT NULL,
	"external_id_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"profile" text NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_managed_connection_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_record_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"sequence" integer NOT NULL,
	"type" text NOT NULL,
	"actor_id" text NOT NULL,
	"credential_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_managed_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"creation_request_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"status" text NOT NULL,
	"revision" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text NOT NULL,
	"decommission_started_at" timestamp with time zone,
	"decommission_started_by" text,
	"decommissioned_at" timestamp with time zone,
	"decommissioned_by" text
);
--> statement-breakpoint
CREATE TABLE "scim_managed_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_record_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"token_digest" text NOT NULL,
	"hash_version" text NOT NULL,
	"active_slot_key" text NOT NULL,
	"status" text NOT NULL,
	"serialized_scopes" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"decommissioned_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scim_projection_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"scim_user_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" text NOT NULL,
	"source_value" text,
	"role" text NOT NULL,
	"grant_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_subjects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"profile_source_id" text,
	"revision" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scim_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_user_key" text NOT NULL,
	"user_name" text NOT NULL,
	"user_name_key" text NOT NULL,
	"primary_email" text NOT NULL,
	"work_email_value_index" text NOT NULL,
	"email_value_index" text NOT NULL,
	"display_name" text NOT NULL,
	"formatted_name" text NOT NULL,
	"given_name" text,
	"family_name" text,
	"serialized_emails" text NOT NULL,
	"serialized_attributes" text,
	"external_id" text,
	"external_id_key" text,
	"active" boolean NOT NULL,
	"order_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_actions" ADD COLUMN "by_directory" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "scim_connection_bindings_connection_id_idx" ON "scim_connection_bindings" ("connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_connection_bindings_connection_key_key" ON "scim_connection_bindings" ("connection_key");--> statement-breakpoint
CREATE INDEX "scim_group_members_connection_id_idx" ON "scim_group_members" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_group_members_group_id_idx" ON "scim_group_members" ("group_id");--> statement-breakpoint
CREATE INDEX "scim_group_members_scim_user_id_idx" ON "scim_group_members" ("scim_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_group_members_membership_key_key" ON "scim_group_members" ("membership_key");--> statement-breakpoint
CREATE INDEX "scim_groups_connection_id_idx" ON "scim_groups" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_groups_provisioning_domain_id_idx" ON "scim_groups" ("provisioning_domain_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_display_name_key_key" ON "scim_groups" ("display_name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_external_id_key_key" ON "scim_groups" ("external_id_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_order_key_key" ON "scim_groups" ("order_key");--> statement-breakpoint
CREATE INDEX "scim_identity_tombstones_connection_id_idx" ON "scim_identity_tombstones" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_identity_tombstones_provisioning_domain_id_idx" ON "scim_identity_tombstones" ("provisioning_domain_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_identity_tombstones_external_id_key_key" ON "scim_identity_tombstones" ("external_id_key");--> statement-breakpoint
CREATE INDEX "scim_identity_tombstones_user_id_idx" ON "scim_identity_tombstones" ("user_id");--> statement-breakpoint
CREATE INDEX "scim_managed_connection_events_connection_record_id_idx" ON "scim_managed_connection_events" ("connection_record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_managed_connection_events_event_key_key" ON "scim_managed_connection_events" ("event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_managed_connections_creation_request_id_key" ON "scim_managed_connections" ("creation_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_managed_connections_connection_id_key" ON "scim_managed_connections" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_managed_connections_provisioning_domain_id_idx" ON "scim_managed_connections" ("provisioning_domain_id");--> statement-breakpoint
CREATE INDEX "scim_managed_credentials_connection_record_id_idx" ON "scim_managed_credentials" ("connection_record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_managed_credentials_credential_id_key" ON "scim_managed_credentials" ("credential_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_managed_credentials_active_slot_key_key" ON "scim_managed_credentials" ("active_slot_key");--> statement-breakpoint
CREATE INDEX "scim_projection_grants_connection_id_idx" ON "scim_projection_grants" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_projection_grants_provisioning_domain_id_idx" ON "scim_projection_grants" ("provisioning_domain_id");--> statement-breakpoint
CREATE INDEX "scim_projection_grants_scim_user_id_idx" ON "scim_projection_grants" ("scim_user_id");--> statement-breakpoint
CREATE INDEX "scim_projection_grants_user_id_idx" ON "scim_projection_grants" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_projection_grants_grant_key_key" ON "scim_projection_grants" ("grant_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_subjects_user_id_key" ON "scim_subjects" ("user_id");--> statement-breakpoint
CREATE INDEX "scim_subjects_profile_source_id_idx" ON "scim_subjects" ("profile_source_id");--> statement-breakpoint
CREATE INDEX "scim_users_connection_id_idx" ON "scim_users" ("connection_id");--> statement-breakpoint
CREATE INDEX "scim_users_provisioning_domain_id_idx" ON "scim_users" ("provisioning_domain_id");--> statement-breakpoint
CREATE INDEX "scim_users_user_id_idx" ON "scim_users" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_connection_user_key_key" ON "scim_users" ("connection_user_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_user_name_key_key" ON "scim_users" ("user_name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_external_id_key_key" ON "scim_users" ("external_id_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_order_key_key" ON "scim_users" ("order_key");--> statement-breakpoint
ALTER TABLE "scim_group_members" ADD CONSTRAINT "scim_group_members_group_id_scim_groups_id_fkey" FOREIGN KEY ("group_id") REFERENCES "scim_groups"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_group_members" ADD CONSTRAINT "scim_group_members_scim_user_id_scim_users_id_fkey" FOREIGN KEY ("scim_user_id") REFERENCES "scim_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_identity_tombstones" ADD CONSTRAINT "scim_identity_tombstones_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_managed_connection_events" ADD CONSTRAINT "scim_managed_connection_events_FIOGj332ocST_fkey" FOREIGN KEY ("connection_record_id") REFERENCES "scim_managed_connections"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_managed_credentials" ADD CONSTRAINT "scim_managed_credentials_rw88kLbhuZ89_fkey" FOREIGN KEY ("connection_record_id") REFERENCES "scim_managed_connections"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_projection_grants" ADD CONSTRAINT "scim_projection_grants_scim_user_id_scim_users_id_fkey" FOREIGN KEY ("scim_user_id") REFERENCES "scim_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_projection_grants" ADD CONSTRAINT "scim_projection_grants_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_subjects" ADD CONSTRAINT "scim_subjects_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;