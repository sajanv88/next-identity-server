CREATE TYPE "activity_event_type" AS ENUM('sign_in', 'sign_in_failed', 'sign_out', 'consent_granted', 'consent_denied', 'token_issued', 'token_refused', 'token_revoked', 'grant_removed');--> statement-breakpoint
CREATE TABLE "activity_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" "activity_event_type" NOT NULL,
	"user_id" uuid,
	"client_id" text,
	"organization_id" uuid,
	"resources" text[] DEFAULT '{}'::text[] NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"actor_client_id" text,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE INDEX "activity_events_at_idx" ON "activity_events" ("at");--> statement-breakpoint
CREATE INDEX "activity_events_user_id_at_idx" ON "activity_events" ("user_id","at");--> statement-breakpoint
CREATE INDEX "activity_events_client_id_at_idx" ON "activity_events" ("client_id","at");