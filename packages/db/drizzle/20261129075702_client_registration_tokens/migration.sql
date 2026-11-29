CREATE TABLE "client_registration_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"max_registrations" integer NOT NULL,
	"registrations" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "client_registration_tokens_token_hash_key" ON "client_registration_tokens" ("token_hash");--> statement-breakpoint
CREATE INDEX "client_registration_tokens_created_at_idx" ON "client_registration_tokens" ("created_at");