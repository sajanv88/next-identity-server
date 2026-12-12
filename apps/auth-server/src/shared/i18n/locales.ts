// A new language: add it here and as a dictionary in ./dictionaries.

export const SHIPPED_LOCALES = ["en", "nl", "ta"] as const;

export type Locale = (typeof SHIPPED_LOCALES)[number];

export const SOURCE_LOCALE: Locale = "en";

export const LOCALE_COOKIE = "locale";

export type LocaleInfo = {
  name: string;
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

export type LocaleSettings = { enabled: readonly Locale[]; defaultLocale: Locale };

/** Falls back to the deployment's settings, so a language dropped from a release can't leave none. */
export function usableLocaleSettings(
  stored: { enabled: readonly string[]; defaultLocale: string } | undefined,
  fallback: LocaleSettings,
): LocaleSettings {
  if (!stored) return fallback;
  const enabled = SHIPPED_LOCALES.filter((locale) => stored.enabled.includes(locale));
  const defaultLocale = enabled.find((locale) => locale === stored.defaultLocale);
  return defaultLocale ? { enabled, defaultLocale } : fallback;
}
