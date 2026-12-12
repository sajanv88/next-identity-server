import { match } from "@formatjs/intl-localematcher";
import Negotiator from "negotiator";
import {
  hasLocale,
  LOCALE_COOKIE,
  type Locale,
  type LocaleSettings,
  SHIPPED_LOCALES,
} from "./locales";

// No locale in the URL: apps, emails and the OIDC endpoints all link to /login. The first of
// these naming a language that's on wins: the menu's cookie (the person's own choice beats an
// app's hint), ui_locales, the account's language, Accept-Language, the default.

export type LocaleSignals = {
  uiLocales?: string | null | undefined;
  cookie?: string | null | undefined;
  account?: string | null | undefined;
  acceptLanguage?: string | null | undefined;
};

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

export function bestLocale(requested: string[], enabled: readonly Locale[]): Locale | undefined {
  const tags = validTags(requested);
  if (tags.length === 0 || enabled.length === 0) return undefined;
  // "lookup" only drops subtags (nl-BE is nl). The default "best fit" also guesses a related
  // language from CLDR's distances (Tamil to English), which would beat the next step.
  const found = match(tags, [...enabled], NO_MATCH, { algorithm: "lookup" });
  return hasLocale(found) && enabled.includes(found) ? found : undefined;
}

export function acceptedLanguages(header: string | null | undefined): string[] {
  if (!header || header.length > MAX_HEADER_LENGTH) return [];
  return new Negotiator({ headers: { "accept-language": header } }).languages();
}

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

/** From the proxy's x-pathname. */
export function uiLocalesOf(pathAndQuery: string | null | undefined): string | null {
  if (!pathAndQuery) return null;
  const query = pathAndQuery.indexOf("?");
  return query === -1 ? null : new URLSearchParams(pathAndQuery.slice(query + 1)).get("ui_locales");
}

export function accountLocale(
  account: string | null | undefined,
  settings: LocaleSettings,
): Locale {
  return chosen(account, settings.enabled) ?? settings.defaultLocale;
}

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
 * A new account's language. Reads no settings: it runs inside Better Auth's sign-up
 * transaction, where a database read would wait on the transaction itself.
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

/** Set by callAuth to the page's language, so the emails Better Auth sends match the page. */
export const PAGE_LOCALE_HEADER = "x-locale";

function cookieValue(header: string | null | undefined, name: string): string | undefined {
  if (!header || header.length > 8192) return undefined;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}
