// The languages this server ships translations for, and what's needed to pick one. Pure, for
// the server, the browser and the env schema alike. A language is added here and as a
// dictionary in ./dictionaries; LOCALES (or the admin's Languages screen) decides which are on.

export const SHIPPED_LOCALES = ["en", "nl", "ta"] as const;

export type Locale = (typeof SHIPPED_LOCALES)[number];

/** The language the strings are written in first, and the last resort. */
export const SOURCE_LOCALE: Locale = "en";

/** The language someone chose in the language menu. */
export const LOCALE_COOKIE = "locale";

export type LocaleInfo = {
  /** The language's own name for itself, as the menu shows it. */
  name: string;
  /** Its English name, for the admin screen. */
  englishName: string;
  dir: "ltr" | "rtl";
};

export const LOCALE_INFO: Record<Locale, LocaleInfo> = {
  en: { name: "English", englishName: "English", dir: "ltr" },
  nl: { name: "Nederlands", englishName: "Dutch", dir: "ltr" },
  ta: { name: "தமிழ்", englishName: "Tamil", dir: "ltr" },
};

export function hasLocale(value: string): value is Locale {
  return (SHIPPED_LOCALES as readonly string[]).includes(value);
}

/** Which languages are on, and the one people see when nothing else picks one. */
export type LocaleSettings = { enabled: readonly Locale[]; defaultLocale: Locale };

/**
 * Settings that are safe to use: shipped languages only, in the shipped order, the default
 * among them. Anything else falls back to `fallback` (the deployment's), so a language taken
 * out of a release can't leave the server with none.
 */
export function usableLocaleSettings(
  stored: { enabled: readonly string[]; defaultLocale: string } | undefined,
  fallback: LocaleSettings,
): LocaleSettings {
  if (!stored) return fallback;
  const enabled = SHIPPED_LOCALES.filter((locale) => stored.enabled.includes(locale));
  const defaultLocale = enabled.find((locale) => locale === stored.defaultLocale);
  return defaultLocale ? { enabled, defaultLocale } : fallback;
}
