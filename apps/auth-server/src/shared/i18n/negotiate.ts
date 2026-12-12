import { match } from "@formatjs/intl-localematcher";
import Negotiator from "negotiator";
import {
  hasLocale,
  LOCALE_COOKIE,
  type Locale,
  type LocaleSettings,
  SHIPPED_LOCALES,
} from "./locales";

// Which language a person sees, from what the request says, as Next's internationalization
// guide picks one (@formatjs/intl-localematcher and negotiator), but without a locale in the
// URL: apps, emails and the OIDC endpoints all link to /login. The first of these that names a
// language that's on wins:
//
// 1. the language menu's cookie: what the person chose here wins over any hint;
// 2. ui_locales in the app's authorization request (OpenID Connect Core 3.1.2.1), which the
//    signed query carries through every auth page;
// 3. the signed-in person's saved language;
// 4. the browser's Accept-Language;
// 5. the default.

export type LocaleSignals = {
  uiLocales?: string | null | undefined;
  cookie?: string | null | undefined;
  account?: string | null | undefined;
  acceptLanguage?: string | null | undefined;
};

/** Browser input: a few tags of a sane length are plenty. */
const MAX_TAGS = 10;
const MAX_HEADER_LENGTH = 1024;
const NO_MATCH = "und";

function validTags(tags: string[]): string[] {
  return tags.slice(0, MAX_TAGS).filter((tag) => {
    if (tag.length === 0 || tag.length > 35 || tag === "*") return false;
    try {
      Intl.getCanonicalLocales(tag);
      return true;
    } catch {
      return false;
    }
  });
}

/** The best of `enabled` for a list of language tags in order of preference, if any fits. */
export function bestLocale(requested: string[], enabled: readonly Locale[]): Locale | undefined {
  const tags = validTags(requested);
  if (tags.length === 0 || enabled.length === 0) return undefined;
  // "lookup" only drops subtags (nl-BE is nl). The default "best fit" also guesses a related
  // language from CLDR's distances (Tamil to English), which would beat the next step.
  const found = match(tags, [...enabled], NO_MATCH, { algorithm: "lookup" });
  return hasLocale(found) && enabled.includes(found) ? found : undefined;
}

/** The languages an Accept-Language header asks for, best first. */
export function acceptedLanguages(header: string | null | undefined): string[] {
  if (!header || header.length > MAX_HEADER_LENGTH) return [];
  return new Negotiator({ headers: { "accept-language": header } }).languages();
}

/** ui_locales: space-separated tags, in order of preference. */
export function requestedUiLocales(value: string | null | undefined): string[] {
  if (!value || value.length > MAX_HEADER_LENGTH) return [];
  return value.split(" ").filter(Boolean);
}

function chosen(value: string | null | undefined, enabled: readonly Locale[]) {
  return value && hasLocale(value) && enabled.includes(value) ? value : undefined;
}

export function pickLocale(signals: LocaleSignals, settings: LocaleSettings): Locale {
  const { enabled, defaultLocale } = settings;
  return (
    chosen(signals.cookie, enabled) ??
    bestLocale(requestedUiLocales(signals.uiLocales), enabled) ??
    chosen(signals.account, enabled) ??
    bestLocale(acceptedLanguages(signals.acceptLanguage), enabled) ??
    defaultLocale
  );
}

/** ui_locales from a page's path and query (the proxy's x-pathname), if it has one. */
export function uiLocalesOf(pathAndQuery: string | null | undefined): string | null {
  if (!pathAndQuery) return null;
  const query = pathAndQuery.indexOf("?");
  return query === -1 ? null : new URLSearchParams(pathAndQuery.slice(query + 1)).get("ui_locales");
}

/** The language of someone's emails when no request says anything: theirs, else the default. */
export function accountLocale(
  account: string | null | undefined,
  settings: LocaleSettings,
): Locale {
  return chosen(account, settings.enabled) ?? settings.defaultLocale;
}

/**
 * The language of an email: the person's saved language, else the language of the page that
 * led to it (`x-locale`, which callAuth sets from the page), else what the request says.
 */
export function emailLocale(
  account: string | null | undefined,
  request: { headers: Headers } | undefined,
  settings: LocaleSettings,
): Locale {
  const headers = request?.headers;
  return (
    chosen(account, settings.enabled) ??
    pickLocale(
      {
        uiLocales: headers?.get(PAGE_LOCALE_HEADER),
        cookie: cookieValue(headers?.get("cookie"), LOCALE_COOKIE),
        acceptLanguage: headers?.get("accept-language"),
      },
      settings,
    )
  );
}

/**
 * The language a request asks for, of those the server ships, whether or not it's on now:
 * what a new account is given. No settings to read, so it's safe inside Better Auth's
 * transaction (a database read there would wait on the transaction itself). Which of them is
 * on is decided each time the language is used (accountLocale, emailLocale).
 */
export function requestedLocale(request: { headers: Headers } | undefined): Locale | null {
  const headers = request?.headers;
  const cookie = cookieValue(headers?.get("cookie"), LOCALE_COOKIE);
  return (
    bestLocale(requestedUiLocales(headers?.get(PAGE_LOCALE_HEADER)), SHIPPED_LOCALES) ??
    (cookie && hasLocale(cookie) ? cookie : undefined) ??
    bestLocale(acceptedLanguages(headers?.get("accept-language")), SHIPPED_LOCALES) ??
    null
  );
}

/**
 * The header callAuth adds to the requests it makes for a page: the language that page is in,
 * so what Better Auth sends from that request (a confirmation email) is in it too.
 */
export const PAGE_LOCALE_HEADER = "x-locale";

function cookieValue(header: string | null | undefined, name: string): string | undefined {
  if (!header || header.length > 8192) return undefined;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}
