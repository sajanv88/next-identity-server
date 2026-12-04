CREATE TYPE "management_request_action" AS ENUM('user.sign_out', 'user.disable', 'user.enable');--> statement-breakpoint
CREATE TYPE "management_request_status" AS ENUM('pending', 'approved', 'denied', 'expired', 'failed');--> statement-breakpoint
CREATE TABLE "management_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"action" "management_request_action" NOT NULL,
	"target_user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"disable_until" timestamp with time zone,
	"reason" text,
	"status" "management_request_status" DEFAULT 'pending'::"management_request_status" NOT NULL,
	"note" text,
	"problem" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "management_requests_pending_key" ON "management_requests" ("client_id","action","target_user_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "management_requests_status_created_at_idx" ON "management_requests" ("status","created_at");--> statement-breakpoint
CREATE INDEX "management_requests_target_user_id_idx" ON "management_requests" ("target_user_id");--> statement-breakpoint
ALTER TABLE "management_requests" ADD CONSTRAINT "management_requests_target_user_id_users_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "management_requests" ADD CONSTRAINT "management_requests_decided_by_user_id_users_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;