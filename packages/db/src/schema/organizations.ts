import { index, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./_columns";

// A customer company, as far as identity goes: its name, the email domains it has proven it
// owns, and (through sso_providers.organization_id) its company sign-in. Who belongs to it, and
// with which role, is the platform's: this table is a reference to the platform's organization,
// under the platform's own id, never a list of members. Not one of Better Auth's tables.
export const organizations = snakeCase.table(
  "organizations",
  {
    // The platform's id when the platform made it; a random one when it was made here, for one
    // SSO provider, by an admin or by the migration that introduced organizations.
    id: uuid().primaryKey().defaultRandom(),
    // Shown on the sign-in page. Not secret.
    name: text().notNull(),
    // The service client that made it (the platform); null when it was made here, with a
    // provider, and goes when that provider does.
    createdByClient: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("organizations_created_at_idx").on(t.createdAt)],
);

// The email domains an organization claims, each proven by a TXT record. One domain, one
// organization: the unique index keeps two companies from claiming the same one.
export const organizationDomains = snakeCase.table(
  "organization_domains",
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // Lowercased, as the SSO plugin and the sign-in pages compare them.
    domain: text().notNull(),
    // When its record was found; null until then.
    verifiedAt: timestamptz(),
    // The SSO provider whose record format proved it, for a domain verified before
    // organizations existed: that record is still accepted, so nobody has to change their DNS.
    legacyProviderId: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("organization_domains_domain_key").on(t.domain),
    index("organization_domains_organization_id_idx").on(t.organizationId),
  ],
);

export type Organization = typeof organizations.$inferSelect;
export type OrganizationDomain = typeof organizationDomains.$inferSelect;
