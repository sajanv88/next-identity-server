import "server-only";
import { db, setUserLocale } from "@repo/db";
import { cookies } from "next/headers";
import { getSession } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { hasLocale, LOCALE_COOKIE, type Locale } from "./locales";
import { getLocaleSettings } from "./settings-cache";

const YEAR = 60 * 60 * 24 * 365;

export async function enabledLocale(value: unknown): Promise<Locale | undefined> {
  if (typeof value !== "string" || !hasLocale(value)) return undefined;
  return (await getLocaleSettings()).enabled.includes(value) ? value : undefined;
}

/** In this browser, and on a signed-in person's account so their emails follow. */
export async function rememberLanguage(locale: Locale): Promise<void> {
  (await cookies()).set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: YEAR,
    sameSite: "lax",
    secure: env().isProduction,
    httpOnly: true,
  });
  const session = await getSession();
  if (session) await setUserLocale(db, session.user.id, locale);
}
