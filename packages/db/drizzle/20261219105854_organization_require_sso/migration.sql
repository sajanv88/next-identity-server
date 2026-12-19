ALTER TYPE "organization_action_kind" ADD VALUE 'organization.require_sso';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "require_sso" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- What a provider required becomes its organization's setting, then every provider of an
-- organization takes that setting, so nobody's sign-in changes.
UPDATE "organizations" SET "require_sso" = true
WHERE EXISTS (
  SELECT 1 FROM "sso_providers"
  WHERE "sso_providers"."organization_id" = "organizations"."id" AND "sso_providers"."enforced"
);--> statement-breakpoint
UPDATE "sso_providers" SET "enforced" = "organizations"."require_sso"
FROM "organizations" WHERE "sso_providers"."organization_id" = "organizations"."id";
