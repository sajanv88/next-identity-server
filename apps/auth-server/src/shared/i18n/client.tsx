"use client";

import { createContext, type ReactNode, use } from "react";
import type { Dictionary } from "./dictionaries";
import type { Locale } from "./locales";

// Only the strings shared by client components everywhere; a form's own come as props.

export type CommonStrings = Dictionary["common"];

type ClientI18n = { locale: Locale; common: CommonStrings };

const I18nContext = createContext<ClientI18n | null>(null);

export function I18nProvider({ locale, common, children }: ClientI18n & { children: ReactNode }) {
  return <I18nContext value={{ locale, common }}>{children}</I18nContext>;
}

export function useI18n(): ClientI18n {
  const value = use(I18nContext);
  if (!value) throw new Error("useI18n needs the I18nProvider of the root layout");
  return value;
}
