import "server-only";
import { db, getLocaleSettings as readLocaleSettings } from "@repo/db";
import { connection } from "next/server";
import { env } from "@/shared/config/env";
import { createLocaleSettings, type LocaleSettingsCache } from "./locale-settings";
import type { LocaleSettings } from "./locales";

const LOCALE_SETTINGS_KEY = Symbol.for("next-identity.locale-settings");
const processWide = globalThis as typeof globalThis & {
  [LOCALE_SETTINGS_KEY]?: LocaleSettingsCache;
};

/**
 * Which languages are on, cached once per process (on globalThis, as the trusted origins are:
 * Next bundles /api/auth apart from the server actions, and a module's own variable would be
 * a copy per bundle, so the admin screen's clear() wouldn't reach the other).
 */
export function getLocaleSettingsCache(): LocaleSettingsCache {
  processWide[LOCALE_SETTINGS_KEY] ??= createLocaleSettings(
    () => readLocaleSettings(db),
    env().locales,
  );
  return processWide[LOCALE_SETTINGS_KEY];
}

/**
 * Which languages are on now. Per request: the cache checks its age with the clock, which a
 * page may only read once it's rendering for a request (Cache Components; dev's prerender
 * check flags it otherwise), as readSession does in session.ts.
 */
export async function getLocaleSettings(): Promise<LocaleSettings> {
  await connection();
  return getLocaleSettingsCache().get();
}
