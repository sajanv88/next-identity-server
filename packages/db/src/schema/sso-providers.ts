import { boolean, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./_columns";
import { organizations } from "./organizations";
import { users } from "./users";

// @better-auth/sso, model "ssoProvider": a company's identity provider, added by an admin. The
// plugin keeps `oidcConfig` and `samlConfig` as JSON text, and `userId` is the admin who added
// it. `name`, `disabled`, `enforced` and `allowSignUp` are ours (additionalFields; `enforced` is
// a copy of its organization's `require_sso`, which the session policy reads). The plugin
// reads `organizationId` only with Better Auth's organization plugin, which isn't installed: here
// it's the organization the provider signs in for, and `domain`/`domainVerified` are copies of
// that organization's verified domains, which the plugin checks at sign-in.
export const ssoProviders = snakeCase.table(
  "sso_providers",
  {
    id: uuid().primaryKey().defaultRandom(),
    providerId: text().notNull(),
    issuer: text().notNull(),
    domain: text().notNull(),
    domainVerified: boolean().notNull().default(false),
    oidcConfig: text(),
    samlConfig: text(),
    userId: uuid().references(() => users.id, { onDelete: "set null" }),
    organizationId: uuid().references(() => organizations.id, { onDelete: "restrict" }),
    name: text().notNull(),
    disabled: boolean().notNull().default(false),
    enforced: boolean().notNull().default(false),
    allowSignUp: boolean().notNull().default(true),
    // Until then, a provider that isn't on yet may sign someone in: its organization's admin
    // testing it from a setup link. Ours (additionalFields), read at sign-in like `disabled`.
    testUntil: timestamptz(),
    // When it was first turned on, by an admin or from a setup link; null while it never was.
    enabledAt: timestamptz(),
    // Added from its organization's setup link. Only such a provider, while it never was on,
    // may be tested and turned on from there.
    addedFromSetup: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("sso_providers_provider_id_key").on(t.providerId)],
);

export type SsoProvider = typeof ssoProviders.$inferSelect;
