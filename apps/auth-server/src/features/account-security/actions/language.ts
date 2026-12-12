"use server";

import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { requireSession } from "@/shared/auth/session";
import { enabledLocale, rememberLanguage } from "@/shared/i18n/choose";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { text } from "@/shared/validation/form-data";
import type { LanguageState } from "../types";

/**
 * My profile's language: the session (Next has checked the Origin), then a language that's on.
 * It's saved on the account (for emails) and in this browser; the page re-renders in it.
 */
export async function saveLanguageAction(
  previous: LanguageState,
  form: FormData,
): Promise<LanguageState> {
  await requireSession(SECURITY_PAGES.password);
  const attempt = previous.attempt + 1;
  const locale = await enabledLocale(text(form, "locale"));
  if (!locale) return { attempt, saved: false };
  await traceFlow("account.language.change", async () => {
    await rememberLanguage(locale);
    return { kind: "ok" as const };
  });
  return { attempt, saved: true };
}
