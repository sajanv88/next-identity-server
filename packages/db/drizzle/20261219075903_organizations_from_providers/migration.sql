-- Every SSO provider made before organizations gets an organization of its own, under the
-- provider's own id, named after it, with its domains. A domain the provider had verified stays
-- verified, and remembers the provider, whose TXT record format is still accepted for it, so
-- nobody has to change their DNS. Sign-in doesn't change: the provider's own columns stay as
-- they were. Safe to run twice: a provider with an organization is left alone.
INSERT INTO "organizations" ("id", "name", "created_at", "updated_at")
SELECT "id", "name", "created_at", now()
FROM "sso_providers"
WHERE "organization_id" IS NULL
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "organization_domains" ("organization_id", "domain", "verified_at", "legacy_provider_id")
SELECT p."id", d."domain", CASE WHEN p."domain_verified" THEN now() END, p."provider_id"
FROM "sso_providers" p
CROSS JOIN LATERAL (
  SELECT DISTINCT lower(trim(part)) AS "domain"
  FROM unnest(string_to_array(p."domain", ',')) AS part
) d
WHERE p."organization_id" IS NULL AND d."domain" <> ''
ON CONFLICT ("domain") DO NOTHING;
--> statement-breakpoint
UPDATE "sso_providers" SET "organization_id" = "id" WHERE "organization_id" IS NULL;
