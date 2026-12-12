import { type CachedRead, createCachedRead } from "@/shared/config/cached-read";
import { type LocaleSettings, usableLocaleSettings } from "./locales";

// Which languages are on: the admin's choice on the Languages screen, else the deployment's
// LOCALES and DEFAULT_LOCALE. Read on every page and in every email, so it's cached like the
// trusted origins (cached-read.ts). No imports from Next: createAuth uses it.

export const LOCALE_SETTINGS_TTL_SECONDS = 30;

export type LocaleSettingsCache = CachedRead<LocaleSettings>;

type Stored = { enabled: readonly string[]; defaultLocale: string } | undefined;

export function createLocaleSettings(
  load: () => Promise<Stored>,
  fallback: LocaleSettings,
  {
    ttlMs = LOCALE_SETTINGS_TTL_SECONDS * 1000,
    now = Date.now,
    onError = (error: unknown) =>
      console.error("i18n: reading the language settings failed", error),
  }: { ttlMs?: number; now?: () => number; onError?: (error: unknown) => void } = {},
): LocaleSettingsCache {
  return createCachedRead(async () => usableLocaleSettings(await load(), fallback), fallback, {
    ttlMs,
    now,
    onError,
  });
}
