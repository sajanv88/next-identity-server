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

// On globalThis: Next bundles /api/auth apart from the server actions, so a module variable
// would be one cache per bundle, and the admin screen's clear() wouldn't reach the other.
export function getLocaleSettingsCache(): LocaleSettingsCache {
  processWide[LOCALE_SETTINGS_KEY] ??= createLocaleSettings(
    () => readLocaleSettings(db),
    env().locales,
  );
  return processWide[LOCALE_SETTINGS_KEY];
}

// connection() first: the cache reads the clock, which Cache Components only allows at
// request time (dev's prerender check flags it otherwise).
export async function getLocaleSettings(): Promise<LocaleSettings> {
  await connection();
  return getLocaleSettingsCache().get();
}
