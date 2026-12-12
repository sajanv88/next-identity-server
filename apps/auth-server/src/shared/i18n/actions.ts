"use server";

import { enabledLocale, rememberLanguage } from "./choose";

/**
 * Public, as the auth pages have the menu: it only sets this browser's cookie, or the
 * signed-in person's own language, and only to a language that's on.
 */
export async function chooseLanguageAction(choice: string): Promise<void> {
  const locale = await enabledLocale(choice);
  if (locale) await rememberLanguage(locale);
}
