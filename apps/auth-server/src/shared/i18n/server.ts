import "server-only";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { getSession } from "@/shared/auth/session";
import { type Dictionary, getDictionary } from "./dictionaries";
import type { LanguageChoice } from "./language-menu";
import { LOCALE_COOKIE, LOCALE_INFO, type Locale, SHIPPED_LOCALES } from "./locales";
import { pickLocale, uiLocalesOf } from "./negotiate";
import { getLocaleSettings } from "./settings-cache";

export { getLocaleSettings, getLocaleSettingsCache } from "./settings-cache";

// The language of this request, for pages, layouts and server actions.

/** The language this request is shown in (negotiate.ts has the order). Once per request. */
export const getLocale = cache(async (): Promise<Locale> => {
  // The request first: a page prerendered at build time (the not-found page) stops here and
  // renders per request, before anything reads the settings, which aren't there at build.
  const [requestHeaders, cookieStore] = await Promise.all([headers(), cookies()]);
  const [settings, session] = await Promise.all([getLocaleSettings(), getSession()]);
  return pickLocale(
    {
      uiLocales: uiLocalesOf(requestHeaders.get("x-pathname")),
      cookie: cookieStore.get(LOCALE_COOKIE)?.value,
      account: session?.user.locale,
      acceptLanguage: requestHeaders.get("accept-language"),
    },
    settings,
  );
});

export type I18n = { locale: Locale; dir: "ltr" | "rtl"; t: Dictionary };

/** The request's language and its dictionary. Once per request. */
export const getI18n = cache(async (): Promise<I18n> => {
  const locale = await getLocale();
  return { locale, dir: LOCALE_INFO[locale].dir, t: await getDictionary(locale) };
});

/** The languages the menu offers: those that are on, each in its own name. */
export async function languageChoices(): Promise<LanguageChoice[]> {
  const { enabled } = await getLocaleSettings();
  return SHIPPED_LOCALES.filter((code) => enabled.includes(code)).map((code) => ({
    code,
    name: LOCALE_INFO[code].name,
  }));
}
