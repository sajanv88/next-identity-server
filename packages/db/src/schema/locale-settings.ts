import { sql } from "drizzle-orm";
import { check, smallint, snakeCase, text, uuid } from "drizzle-orm/pg-core";
import { updatedAt } from "./_columns";
import { users } from "./users";

// What an admin set on /admin/languages: one row (id is always 1). With no row, the
// deployment's LOCALES and DEFAULT_LOCALE apply. Not one of Better Auth's tables.
export const localeSettings = snakeCase.table(
  "locale_settings",
  {
    id: smallint().primaryKey().default(1),
    enabled: text().array().notNull(),
    defaultLocale: text().notNull(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [check("locale_settings_single_row", sql`${t.id} = 1`)],
);

export type LocaleSettingsRow = typeof localeSettings.$inferSelect;
