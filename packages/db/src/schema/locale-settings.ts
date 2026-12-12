import { sql } from "drizzle-orm";
import { check, smallint, snakeCase, text, uuid } from "drizzle-orm/pg-core";
import { updatedAt } from "./_columns";
import { users } from "./users";

// Which of the languages the server ships are on, and which one people see when nothing else
// picks one: what an admin set on /admin/languages. One row at most (id is always 1); with no
// row, the deployment's LOCALES and DEFAULT_LOCALE apply. Not one of Better Auth's tables.
// The app checks the codes against the languages it ships before writing them.
export const localeSettings = snakeCase.table(
  "locale_settings",
  {
    id: smallint().primaryKey().default(1),
    enabled: text().array().notNull(),
    defaultLocale: text().notNull(),
    // The admin who changed it last; a deleted admin leaves the settings with no one.
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [check("locale_settings_single_row", sql`${t.id} = 1`)],
);

export type LocaleSettingsRow = typeof localeSettings.$inferSelect;
