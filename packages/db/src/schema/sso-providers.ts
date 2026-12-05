import { boolean, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./_columns";
import { users } from "./users";

// @better-auth/sso, model "ssoProvider": a company's identity provider, added by an admin. The
// plugin keeps `oidcConfig` and `samlConfig` as JSON text, and `userId` is the admin who added
// it. `name`, `disabled`, `enforced` and `allowSignUp` are ours (additionalFields).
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
    organizationId: text(),
    name: text().notNull(),
    disabled: boolean().notNull().default(false),
    enforced: boolean().notNull().default(false),
    allowSignUp: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("sso_providers_provider_id_key").on(t.providerId)],
);

export type SsoProvider = typeof ssoProviders.$inferSelect;
