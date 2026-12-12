import type { Executor } from "../executor";
import { localeSettings } from "../schema/locale-settings";

// What an admin set on the languages screen. The caller checks the codes against the
// languages the server ships: these only store and read them.

export type StoredLocaleSettings = {
  enabled: string[];
  defaultLocale: string;
  updatedBy: string | null;
  updatedAt: Date;
};

/** The admin's settings, or undefined while no admin has saved any. */
export async function getLocaleSettings(db: Executor): Promise<StoredLocaleSettings | undefined> {
  const [row] = await db
    .select({
      enabled: localeSettings.enabled,
      defaultLocale: localeSettings.defaultLocale,
      updatedBy: localeSettings.updatedBy,
      updatedAt: localeSettings.updatedAt,
    })
    .from(localeSettings)
    .limit(1);
  return row;
}

export type NewLocaleSettings = { enabled: string[]; defaultLocale: string; updatedBy: string };

/** Writes the one row: inserted the first time, replaced after. */
export async function saveLocaleSettings(db: Executor, settings: NewLocaleSettings): Promise<void> {
  await db
    .insert(localeSettings)
    .values({ id: 1, ...settings })
    .onConflictDoUpdate({
      target: localeSettings.id,
      set: { ...settings, updatedAt: new Date() },
    });
}
