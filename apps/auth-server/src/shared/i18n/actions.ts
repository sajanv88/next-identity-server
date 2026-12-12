"use server";

import { enabledLocale, rememberLanguage } from "./choose";

/**
 * The language menu. Public (the auth pages have it): it sets only a cookie on this browser,
 * or the signed-in person's own language, and only to a language that's on. Answering
 * re-renders the page in it.
 */
export async function chooseLanguageAction(choice: string): Promise<void> {
  const locale = await enabledLocale(choice);
  if (locale) await rememberLanguage(locale);
}
