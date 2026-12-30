CREATE TABLE "webhook_disable_lapses" (
	"user_id" uuid,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_disable_lapses_pkey" PRIMARY KEY("user_id","ends_at")
);
--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "organization_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_disable_lapses" ADD CONSTRAINT "webhook_disable_lapses_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;