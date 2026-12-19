import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgEnum,
  smallint,
  snakeCase,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./_columns";
import { oauthClients } from "./oauth-clients";
import { users } from "./users";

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
    // Its managed accounts (at its verified domains) must sign in through its SSO, while it has
    // an enabled provider. Copied to its providers' `enforced`, which the session policy reads.
    requireSso: boolean().notNull().default(false),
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

// What was done to an organization itself, and by whom. A closed set, like admin_actions'.
export const organizationActionKind = pgEnum("organization_action_kind", [
  "organization.create",
  "organization.rename",
  "organization.domains",
  "organization.domains_verified",
  "organization.domain_remove",
  "organization.delete",
  "organization.platform_change",
  "organization.require_sso",
]);

// The audit log of changes to organizations: the platform's, through the organization API, and
// a deployment admin's. Rows are only ever added, and outlive the organization (no foreign key).
export const organizationActions = snakeCase.table(
  "organization_actions",
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid().notNull(),
    action: organizationActionKind().notNull(),
    actorUserId: uuid().references(() => users.id, { onDelete: "set null" }),
    actorClientId: text(),
    // The platform's own user who asked, as the platform said.
    actingUser: text(),
    // Fixed words, domain names and client ids only, never text someone typed.
    detail: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index("organization_actions_organization_id_created_at_idx").on(t.organizationId, t.createdAt),
  ],
);

// Which service client is the platform, as an admin chose it on /admin/organizations: one row
// (id is always 1). With no row, or no client, the organization API answers nobody.
export const organizationSettings = snakeCase.table(
  "organization_settings",
  {
    id: smallint().primaryKey().default(1),
    platformClientId: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("organization_settings_single_row", sql`${t.id} = 1`),
    // A deleted client is no platform any more.
    foreignKey({
      name: "organization_settings_platform_client_id_fkey",
      columns: [t.platformClientId],
      foreignColumns: [oauthClients.clientId],
    }).onDelete("set null"),
  ],
);

export type Organization = typeof organizations.$inferSelect;
export type OrganizationDomain = typeof organizationDomains.$inferSelect;
export type OrganizationAction = typeof organizationActions.$inferSelect;
export type OrganizationActionKind = (typeof organizationActionKind.enumValues)[number];
