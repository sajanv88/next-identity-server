import "server-only";
import { type Executor, getLocaleSettings as readStored, saveLocaleSettings } from "@repo/db";
import type { LocaleSettingsCache } from "@/shared/i18n/locale-settings";
import {
  LOCALE_INFO,
  type Locale,
  type LocaleSettings,
  SHIPPED_LOCALES,
  usableLocaleSettings,
} from "@/shared/i18n/locales";
import type { LanguagesInput } from "../schemas/languages";

export const LANGUAGES_PATH = "/admin/languages";

/** A language as the screen lists it. */
export type LanguageRow = {
  code: Locale;
  name: string;
  englishName: string;
  enabled: boolean;
  isDefault: boolean;
};

export type LanguagesView = {
  rows: LanguageRow[];
  /** No admin has saved any: LOCALES and DEFAULT_LOCALE are in force. */
  fromDeployment: boolean;
};

/** Every shipped language, with whether it's on now and which is the default. */
export async function languagesView(
  database: Executor,
  deployment: LocaleSettings,
): Promise<LanguagesView> {
  const stored = await readStored(database);
  const settings = usableLocaleSettings(stored, deployment);
  return {
    fromDeployment: stored === undefined,
    rows: SHIPPED_LOCALES.map((code) => ({
      code,
      name: LOCALE_INFO[code].name,
      englishName: LOCALE_INFO[code].englishName,
      enabled: settings.enabled.includes(code),
      isDefault: settings.defaultLocale === code,
    })),
  };
}

/**
 * Saves which languages are on and the default, in the shipped order, then clears the cache:
 * at once in this server, within LOCALE_SETTINGS_TTL_SECONDS in the others.
 */
export async function saveLanguages(
  deps: { db: Executor; cache: LocaleSettingsCache },
  actor: string,
  input: LanguagesInput,
): Promise<void> {
  const enabled = SHIPPED_LOCALES.filter((code) => input.enabled.includes(code));
  await saveLocaleSettings(deps.db, {
    enabled,
    defaultLocale: input.defaultLocale,
    updatedBy: actor,
  });
  deps.cache.clear();
}
